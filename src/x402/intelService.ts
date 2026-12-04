import { x402Client } from "@x402/core/client";
import { x402Facilitator } from "@x402/core/facilitator";
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
  x402HTTPClient,
} from "@x402/core/http";
import type { Network, PaymentRequired, PaymentRequirements } from "@x402/core/types";
import { toClientEvmSigner, toFacilitatorEvmSigner } from "@x402/evm";
import { registerExactEvmScheme as registerClientExactEvm } from "@x402/evm/exact/client";
import { registerExactEvmScheme as registerFacilitatorExactEvm } from "@x402/evm/exact/facilitator";
import {
  formatUnits,
  keccak256,
  stringToHex,
  verifyMessage,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import {
  serializeAgentCycle,
  type AgentCycleReport,
  type SpillwayAgentController,
} from "../agent/controller.js";
import {
  classifyRegime,
  scoreB20Universe,
  type ScoredB20Candidate,
  type StrategyRegime,
} from "../agent/strategist.js";
import { BASE_MAINNET_POLICY_REGISTRY, findB20Asset } from "../b20/registry.js";
import {
  fetchAllB20Telemetry,
  fetchTickerTelemetry,
  type B20TelemetryRecord,
} from "../b20/telemetry.js";
import { NON_US_DISCLOSURE } from "../compliance/gate.js";
import { sanitizePublicError } from "../server/sanitizeError.js";

export interface IntelServiceContext {
  chainId: number;
  usdcAddress: Address;
  treasuryAddress: Address;
  priceUsdcAtomic: string;
  publicClient: PublicClient;
  facilitatorWallet: WalletClient;
  agent: SpillwayAgentController;
  fetchTelemetry?: (ticker: string) => Promise<B20TelemetryRecord>;
  fetchUniverse?: () => Promise<B20TelemetryRecord[]>;
  attestationSigner?: WalletClient;
}

export interface IntelRiskSummary {
  corporateActionActive: boolean;
  multiplierDriftBps: string;
  navStatus: B20TelemetryRecord["navStatus"];
  transfersPaused: boolean;
  recommendedTreasuryMode: "NORMAL_OVERFLOW" | "CAUTION_NAV_STALE" | "HALT_PAUSED";
}

export interface IntelExecutionParams {
  b20Precompile: Address;
  chainlinkNavFeed: Address;
  policyRegistry: Address;
  decimals: number;
  multiplierWad: string;
  impliedSharePriceUsdc6: string;
  rawUnitsPer100Usdc: string;
  minRawOut100Usdc50BpsSlippage: string;
  recommendedAllocationBps: number;
  maxVenueSlippageBps: number;
}

export interface IntelCrossAssetRanking {
  rank: number;
  universeSize: number;
  compositeScore: number;
  regime: StrategyRegime;
  topPickTicker: string;
  topCandidates: Array<{
    ticker: string;
    compositeScore: number;
    navStatus: B20TelemetryRecord["navStatus"];
    impliedSharePriceUsd: string;
  }>;
  rotationAdvice: string;
}

export interface LtvStressScenario {
  shockPct: number;
  shockedCollateralUsd: string;
  projectedLtvBps: number;
  creditFrozen: boolean;
  usdcDeleverageRequiredFor20PctLtv: string;
}

export interface IntelAttestation {
  scheme: "eip191-keccak256";
  signer: Address;
  issuedAt: string;
  payloadHash: Hex;
  signature: Hex;
}

const facilitatorCache = new WeakMap<PublicClient, Map<string, x402Facilitator>>();

function getOrCreateFacilitator(
  chainId: number,
  publicClient: PublicClient,
  facilitatorWallet: WalletClient,
): x402Facilitator {
  const account = facilitatorWallet.account;
  if (!account) {
    throw new Error("Facilitator wallet account is required");
  }

  let byKey = facilitatorCache.get(publicClient);
  if (!byKey) {
    byKey = new Map();
    facilitatorCache.set(publicClient, byKey);
  }
  const cacheKey = `${chainId}:${account.address.toLowerCase()}`;
  const cached = byKey.get(cacheKey);
  if (cached) return cached;

  const signer = toFacilitatorEvmSigner({
    address: account.address,
    readContract: (args) =>
      publicClient.readContract({
        address: args.address,
        abi: args.abi as never,
        functionName: args.functionName as never,
        args: args.args as never,
      }),
    verifyTypedData: (args) =>
      publicClient.verifyTypedData({
        address: args.address,
        domain: args.domain as never,
        types: args.types as never,
        primaryType: args.primaryType as never,
        message: args.message as never,
        signature: args.signature,
      }),
    writeContract: (args) =>
      facilitatorWallet.writeContract({
        account,
        chain: facilitatorWallet.chain,
        address: args.address,
        abi: args.abi as never,
        functionName: args.functionName as never,
        args: args.args as never,
        ...(args.gas ? { gas: args.gas } : {}),
      }),
    sendTransaction: (args) =>
      facilitatorWallet.sendTransaction({
        account,
        chain: facilitatorWallet.chain,
        to: args.to,
        data: args.data,
      }),
    waitForTransactionReceipt: (args) =>
      publicClient.waitForTransactionReceipt({
        hash: args.hash,
        ...(args.timeout ? { timeout: args.timeout } : {}),
      }),
    getCode: (args) => publicClient.getCode({ address: args.address }),
  });

  const network: Network = `eip155:${chainId}`;
  const facilitator = new x402Facilitator();
  registerFacilitatorExactEvm(facilitator, {
    signer,
    networks: network,
  });
  byKey.set(cacheKey, facilitator);
  return facilitator;
}

export function buildPaymentRequired(
  requestUrl: string,
  ticker: string,
  ctx: IntelServiceContext,
  errorReason?: string,
): PaymentRequired {
  const network: Network = `eip155:${ctx.chainId}`;
  const requirement: PaymentRequirements = {
    scheme: "exact",
    network,
    asset: ctx.usdcAddress,
    amount: ctx.priceUsdcAtomic,
    payTo: ctx.treasuryAddress,
    maxTimeoutSeconds: 300,
    extra: {
      name: "USDC",
      version: "2",
    },
  };

  return {
    x402Version: 2,
    ...(errorReason ? { error: errorReason } : {}),
    resource: {
      url: requestUrl,
      description: `Spillway Signed B20 Execution Intel, Cross-Asset Ranking & LTV Stress Matrix for ${ticker}`,
      mimeType: "application/json",
    },
    accepts: [requirement],
  };
}

function summarizeRisk(telemetry: B20TelemetryRecord): IntelRiskSummary {
  let recommendedTreasuryMode: IntelRiskSummary["recommendedTreasuryMode"] = "NORMAL_OVERFLOW";
  if (telemetry.isTransfersPaused) {
    recommendedTreasuryMode = "HALT_PAUSED";
  } else if (telemetry.navStatus !== "LIVE") {
    recommendedTreasuryMode = "CAUTION_NAV_STALE";
  }

  return {
    corporateActionActive: telemetry.corporateActionDetected,
    multiplierDriftBps: telemetry.driftBps,
    navStatus: telemetry.navStatus,
    transfersPaused: telemetry.isTransfersPaused,
    recommendedTreasuryMode,
  };
}

function buildExecutionParams(
  telemetry: B20TelemetryRecord,
  recommendedAllocationBps: number,
): IntelExecutionParams {
  const sharePriceUsdc6 = BigInt(telemetry.impliedSharePriceUsdc6 || "0");
  const multWad = BigInt(telemetry.multiplierWad || "1000000000000000000");
  const rawTokenPriceUsdc6 =
    sharePriceUsdc6 > 0n ? (sharePriceUsdc6 * multWad) / 10n ** 18n : 0n;
  const rawUnitsPer100Usdc =
    rawTokenPriceUsdc6 > 0n ? (100_000_000n * 100_000_000n) / rawTokenPriceUsdc6 : 0n;
  const minRawOut50Bps = (rawUnitsPer100Usdc * 9950n) / 10_000n;

  return {
    b20Precompile: telemetry.address as Address,
    chainlinkNavFeed: telemetry.navFeed as Address,
    policyRegistry: BASE_MAINNET_POLICY_REGISTRY,
    decimals: telemetry.decimals,
    multiplierWad: telemetry.multiplierWad,
    impliedSharePriceUsdc6: telemetry.impliedSharePriceUsdc6,
    rawUnitsPer100Usdc: rawUnitsPer100Usdc.toString(),
    minRawOut100Usdc50BpsSlippage: minRawOut50Bps.toString(),
    recommendedAllocationBps,
    maxVenueSlippageBps: 100,
  };
}

function buildCrossAssetRanking(
  target: B20TelemetryRecord,
  scoredUniverse: readonly ScoredB20Candidate[],
): IntelCrossAssetRanking {
  const idx = scoredUniverse.findIndex(
    (c) => c.ticker.toUpperCase() === target.ticker.toUpperCase(),
  );
  const rank = idx >= 0 ? idx + 1 : 1;
  const self = idx >= 0 ? scoredUniverse[idx] : scoredUniverse[0];
  const top = scoredUniverse[0];
  const gate = classifyRegime(self ?? null, 0, false);

  let rotationAdvice: string;
  if (!top || top.ticker.toUpperCase() === target.ticker.toUpperCase()) {
    rotationAdvice = `${target.ticker} is ranked #${rank}/${scoredUniverse.length} (score ${self?.compositeScore ?? 0}/100, ${gate.regime}).`;
  } else {
    rotationAdvice = `${target.ticker} is ranked #${rank}/${scoredUniverse.length} (${target.navStatus}, score ${self?.compositeScore ?? 0}/100); consider rotating overflow to #1 ${top.ticker} (${top.navStatus}, score ${top.compositeScore}/100).`;
  }

  return {
    rank,
    universeSize: scoredUniverse.length,
    compositeScore: self?.compositeScore ?? 0,
    regime: gate.regime,
    topPickTicker: top?.ticker ?? target.ticker,
    topCandidates: scoredUniverse.slice(0, 3).map((c) => ({
      ticker: c.ticker,
      compositeScore: c.compositeScore,
      navStatus: c.navStatus,
      impliedSharePriceUsd: c.impliedSharePriceUsd,
    })),
    rotationAdvice,
  };
}

function buildLtvStressMatrix(): LtvStressScenario[] {
  // Standardized $1,000 collateral position with $250 working-capital debt (25% baseline LTV, 30% freeze cap)
  const baseCollateral = 1000;
  const baseDebt = 250;
  const maxLtvBps = 3000;
  const targetLtv = 0.2;

  return [-10, -20, -30, -40, -50].map((shockPct) => {
    const shockedCollateral = baseCollateral * (1 + shockPct / 100);
    const projectedLtvBps = Math.ceil((baseDebt * 10_000) / shockedCollateral);
    const creditFrozen = projectedLtvBps >= maxLtvBps;
    const rawUnwind = creditFrozen
      ? Math.max(0, (baseDebt - targetLtv * shockedCollateral) / (1 - targetLtv))
      : 0;

    return {
      shockPct,
      shockedCollateralUsd: shockedCollateral.toFixed(2),
      projectedLtvBps,
      creditFrozen,
      usdcDeleverageRequiredFor20PctLtv: rawUnwind.toFixed(2),
    };
  });
}

export function computeIntelAttestationHash(fields: {
  chainId: number;
  ticker: string;
  tokenNavUsd: string;
  multiplierWad: string;
  navUpdatedAt: string;
  recommendedAllocationBps: number;
  issuedAt: string;
}): Hex {
  const canonical = JSON.stringify([
    fields.chainId,
    fields.ticker,
    fields.tokenNavUsd,
    fields.multiplierWad,
    fields.navUpdatedAt,
    fields.recommendedAllocationBps,
    fields.issuedAt,
  ]);
  return keccak256(stringToHex(canonical));
}

export async function verifyIntelAttestation(
  intelBody: {
    chainId: number;
    ticker: string;
    telemetry: { tokenNavUsd: string; multiplierWad: string; navUpdatedAt: string };
    executionParams: { recommendedAllocationBps: number };
    attestation: IntelAttestation;
  },
  expectedSigner?: Address,
): Promise<boolean> {
  if (
    expectedSigner &&
    intelBody.attestation.signer.toLowerCase() !== expectedSigner.toLowerCase()
  ) {
    return false;
  }
  const expectedHash = computeIntelAttestationHash({
    chainId: intelBody.chainId,
    ticker: intelBody.ticker,
    tokenNavUsd: intelBody.telemetry.tokenNavUsd,
    multiplierWad: intelBody.telemetry.multiplierWad,
    navUpdatedAt: intelBody.telemetry.navUpdatedAt,
    recommendedAllocationBps: intelBody.executionParams.recommendedAllocationBps,
    issuedAt: intelBody.attestation.issuedAt,
  });
  if (expectedHash !== intelBody.attestation.payloadHash) {
    return false;
  }
  return verifyMessage({
    address: intelBody.attestation.signer,
    message: { raw: expectedHash },
    signature: intelBody.attestation.signature,
  });
}

function paymentRequiredResponse(
  paymentRequired: PaymentRequired,
  message: string,
): Response {
  const encoded = encodePaymentRequiredHeader(paymentRequired);
  return Response.json(
    {
      error: message,
      ...paymentRequired,
      complianceNotice: NON_US_DISCLOSURE,
    },
    {
      status: 402,
      headers: {
        "PAYMENT-REQUIRED": encoded,
        "Cache-Control": "no-store",
      },
    },
  );
}

export async function handlePaidIntelRequest(
  request: Request,
  ticker: string,
  ctx: IntelServiceContext,
): Promise<Response> {
  const asset = findB20Asset(ticker);
  if (!asset) {
    return Response.json(
      { error: "Unknown B20 ticker", ticker, complianceNotice: NON_US_DISCLOSURE },
      { status: 404 },
    );
  }

  const paymentHeader =
    request.headers.get("payment-signature") ?? request.headers.get("x-payment");

  if (!paymentHeader) {
    const pr = buildPaymentRequired(request.url, asset.ticker, ctx);
    return paymentRequiredResponse(pr, "Payment Required (x402 EIP-3009 USDC)");
  }

  let payload;
  try {
    payload = decodePaymentSignatureHeader(paymentHeader);
  } catch (err) {
    const reason = err instanceof Error ? err.message : "Malformed payment signature header";
    const pr = buildPaymentRequired(request.url, asset.ticker, ctx, reason);
    return paymentRequiredResponse(pr, reason);
  }

  const requirement = buildPaymentRequired(request.url, asset.ticker, ctx).accepts[0];
  const facilitator = getOrCreateFacilitator(
    ctx.chainId,
    ctx.publicClient,
    ctx.facilitatorWallet,
  );

  let verifyResult;
  try {
    verifyResult = await facilitator.verify(payload, requirement);
  } catch (err) {
    const reason = err instanceof Error ? err.message : "Malformed x402 payment payload";
    const pr = buildPaymentRequired(request.url, asset.ticker, ctx, reason);
    return paymentRequiredResponse(pr, reason);
  }

  if (!verifyResult.isValid) {
    const reason = verifyResult.invalidReason ?? "Payment verification failed";
    const pr = buildPaymentRequired(request.url, asset.ticker, ctx, reason);
    return paymentRequiredResponse(pr, reason);
  }

  // Fetch live Base Mainnet telemetry BEFORE settling payment so RPC failure never charges the user
  let telemetry: B20TelemetryRecord;
  let universe: B20TelemetryRecord[] = [];
  try {
    if (ctx.fetchUniverse) {
      universe = await ctx.fetchUniverse();
      const found = universe.find((u) => u.ticker.toUpperCase() === asset.ticker.toUpperCase());
      telemetry = found ?? (await (ctx.fetchTelemetry ?? fetchTickerTelemetry)(asset.ticker));
    } else if (ctx.fetchTelemetry) {
      telemetry = await ctx.fetchTelemetry(asset.ticker);
      universe = [telemetry];
    } else {
      universe = await fetchAllB20Telemetry();
      const found = universe.find((u) => u.ticker.toUpperCase() === asset.ticker.toUpperCase());
      telemetry = found ?? (await fetchTickerTelemetry(asset.ticker));
    }
  } catch (err) {
    console.error("Pre-settlement telemetry fetch failed:", err);
    return Response.json(
      {
        error: "Upstream Base Mainnet telemetry unavailable; payment not settled",
        detail: sanitizePublicError(err),
        complianceNotice: NON_US_DISCLOSURE,
      },
      { status: 502 },
    );
  }

  let settleResult;
  try {
    settleResult = await facilitator.settle(payload, requirement);
  } catch (err) {
    const reason = err instanceof Error ? err.message : "Onchain settlement threw an error";
    const pr = buildPaymentRequired(request.url, asset.ticker, ctx, reason);
    return paymentRequiredResponse(pr, reason);
  }

  if (!settleResult.success) {
    const reason = settleResult.errorReason ?? "Onchain settlement failed";
    const pr = buildPaymentRequired(request.url, asset.ticker, ctx, reason);
    return paymentRequiredResponse(pr, reason);
  }

  let agentCycle: AgentCycleReport | null = null;
  let agentCycleError: string | null = null;
  try {
    agentCycle = await ctx.agent.settleAndRebalance(
      `x402:${asset.ticker}:${Date.now()}`,
      asset.ticker,
      universe,
    );
  } catch (err) {
    agentCycleError = err instanceof Error ? err.message : String(err);
    console.error("Post-settlement agent rebalance failed:", err);
  }

  // Score buyer intelligence objectively against 0 baseline LTV (independent of Spillway's seller treasury debt)
  const scoredUniverse = scoreB20Universe(universe, 0);
  const crossAssetRanking = buildCrossAssetRanking(telemetry, scoredUniverse);
  const selfCandidate =
    scoredUniverse.find((c) => c.ticker.toUpperCase() === asset.ticker.toUpperCase()) ?? null;
  const regimeGate = classifyRegime(selfCandidate, 0, false);
  const executionParams = buildExecutionParams(telemetry, regimeGate.maxAllocationBps);
  const ltvStressMatrix = buildLtvStressMatrix();
  const riskSummary = summarizeRisk(telemetry);

  const signerWallet = ctx.attestationSigner ?? ctx.agent.agentWallet;
  const signerAccount = signerWallet.account;
  let attestation: IntelAttestation | null = null;
  if (signerAccount) {
    const issuedAt = new Date().toISOString();
    const payloadHash = computeIntelAttestationHash({
      chainId: ctx.chainId,
      ticker: asset.ticker,
      tokenNavUsd: telemetry.tokenNavUsd,
      multiplierWad: telemetry.multiplierWad,
      navUpdatedAt: telemetry.navUpdatedAt,
      recommendedAllocationBps: executionParams.recommendedAllocationBps,
      issuedAt,
    });
    const signature = await signerWallet.signMessage({
      account: signerAccount,
      message: { raw: payloadHash },
    });
    attestation = {
      scheme: "eip191-keccak256",
      signer: signerAccount.address,
      issuedAt,
      payloadHash,
      signature,
    };
  }

  const paymentResponseHeader = encodePaymentResponseHeader(settleResult);

  return Response.json(
    {
      tier: "PAID_EXECUTION_INTEL_V2",
      chainId: ctx.chainId,
      ticker: asset.ticker,
      priceUsdc: formatUnits(BigInt(ctx.priceUsdcAtomic), 6),
      telemetry,
      riskSummary,
      executionParams,
      crossAssetRanking,
      ltvStressMatrix,
      attestation,
      settlement: {
        success: settleResult.success,
        transaction: settleResult.transaction,
        network: settleResult.network,
        payer: settleResult.payer ?? verifyResult.payer ?? null,
      },
      agentCycle: agentCycle ? serializeAgentCycle(agentCycle) : null,
      ...(agentCycleError ? { agentCycleError } : {}),
      complianceNotice: NON_US_DISCLOSURE,
    },
    {
      status: 200,
      headers: {
        "PAYMENT-RESPONSE": paymentResponseHeader,
        "Cache-Control": "no-store",
      },
    },
  );
}

/**
 * Standard x402 client flow: sends unpaid request -> parses 402 -> signs EIP-3009 -> retries.
 */
export async function payAndFetchIntel(args: {
  url: string;
  payerAccount: {
    address: Address;
    signTypedData: (msg: never) => Promise<Hex>;
  };
  publicClient: PublicClient;
  fetchFn?: (req: Request) => Promise<Response>;
  headers?: Record<string, string>;
}) {
  const fetcher = args.fetchFn ?? ((req: Request) => fetch(req));
  const initialRes = await fetcher(new Request(args.url, { headers: args.headers }));
  if (initialRes.status !== 402) {
    return { status: initialRes.status, body: await initialRes.json(), response: initialRes };
  }

  const client = new x402Client().setSpendControls(false);
  const signer = toClientEvmSigner(args.payerAccount as never, args.publicClient as never);
  registerClientExactEvm(client, { signer });
  const httpClient = new x402HTTPClient(client);

  const initialBody = await initialRes.json();
  const paymentRequired = httpClient.getPaymentRequiredResponse(
    (name) => initialRes.headers.get(name),
    initialBody,
  );

  const paymentPayload = await httpClient.createPaymentPayload(paymentRequired);
  const paymentHeaders = httpClient.encodePaymentSignatureHeader(paymentPayload);

  const paidRes = await fetcher(
    new Request(args.url, {
      headers: {
        ...(args.headers ?? {}),
        ...paymentHeaders,
      },
    }),
  );

  return {
    status: paidRes.status,
    body: await paidRes.json(),
    response: paidRes,
    paymentRequired,
  };
}
