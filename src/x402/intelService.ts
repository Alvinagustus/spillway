import { randomUUID } from "node:crypto";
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

const INTEL_SCHEMA_VERSION = "spillway.intel.v3";
const DATA_SOURCE_CHAIN_ID = 8453;
const QUOTE_VALIDITY_SECONDS = 60;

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
  network: string;
  executionNetwork: string;
  b20Precompile: Address;
  chainlinkNavFeed: Address;
  policyRegistry: Address;
  decimals: number;
  multiplierWad: string;
  impliedSharePriceUsdc6: string;
  referencePriceUsdc6: string;
  rawUnitsPer100Usdc: string;
  expectedRawOut100Usdc: string;
  minRawOut100Usdc50BpsSlippage: string;
  slippageToleranceBps: number;
  recommendedAllocationBps: number;
  maxVenueSlippageBps: number;
  quoteTimestamp: string;
  quoteExpiresAt: string;
  quoteValiditySeconds: number;
}

export interface RankedAssetEvaluation {
  rank: number;
  ticker: string;
  company: string;
  compositeScore: number;
  freshnessScore: number;
  liquidityDepthScore: number;
  safetyScore: number;
  headroomScore: number;
  navStatus: B20TelemetryRecord["navStatus"];
  impliedSharePriceUsd: string;
  status: "SELECTED" | "ELIGIBLE" | "REJECTED";
  reason: string;
}

export interface IntelCrossAssetRanking {
  rank: number;
  universeSize: number;
  compositeScore: number;
  freshnessScore: number;
  liquidityDepthScore: number;
  liquidityMetricBasis: "onchain_b20_float_mcap_proxy";
  corporateActionRisk: "NONE" | "LOW_DRIFT" | "SPLIT_ADJUSTED" | "PAUSED";
  ltvHeadroomScore: number;
  regime: StrategyRegime;
  topPickTicker: string;
  topCandidates: Array<{
    ticker: string;
    compositeScore: number;
    navStatus: B20TelemetryRecord["navStatus"];
    impliedSharePriceUsd: string;
  }>;
  allRankedAssets: RankedAssetEvaluation[];
  rotationAdvice: string;
}

export interface LtvStressScenario {
  shockPct: number;
  shockedCollateralUsd: string;
  projectedLtvBps: number;
  creditFrozen: boolean;
  usdcDeleverageRequiredFor20PctLtv: string;
}

export interface IntelFinancialRisk {
  riskProfileType: "ILLUSTRATIVE_STANDARD_BASELINE";
  referenceSharePriceUsd: string;
  baselineUiShares: string;
  baselineCollateralUsd: string;
  outstandingDebtUsd: string;
  currentLtvBps: number;
  maxLtvBps: number;
  creditFreezeThresholdBps: number;
  freezeTriggerSharePriceUsd: string;
  recommendedRiskAction:
    | "MONITOR_NORMAL"
    | "HOLD_BUFFER_OFF_HOURS"
    | "REDUCE_LEVERAGE_PREEMPTIVE"
    | "HALT_NEW_BORROWS";
  stressScenarios: LtvStressScenario[];
}

export type DecisionAction = "ALLOCATE" | "WAIT" | "TRIM" | "BLOCK";

export interface IntelDecisionIntelligence {
  signalScope: "MACHINE_TREASURY_GATE_ONLY";
  confidenceBasis: "RULE_BASED_HEURISTIC";
  recommendedAction: DecisionAction;
  selectedTicker: string;
  alternativeTicker: string | null;
  allocationRecommendationBps: number;
  riskExplanation: string;
  invalidationConditions: string[];
  confidence: number;
  dataQuality: "HIGH" | "DEGRADED_OFF_HOURS" | "STALE_OR_PAUSED";
}

export interface IntelAttestation {
  schemaVersion: string;
  scheme: "eip191-keccak256";
  dataSourceChainId: number;
  executionChainId: number;
  nonce: string;
  signer: Address;
  issuedAt: string;
  expiresAt: string;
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
      description: `Spillway Signed B20 Execution Intel, 10-Asset Analysis, LTV Stress Matrix & Decision Packet for ${ticker}`,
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

function classifyCorporateActionRisk(
  telemetry: B20TelemetryRecord,
): IntelCrossAssetRanking["corporateActionRisk"] {
  if (telemetry.isTransfersPaused) return "PAUSED";
  if (!telemetry.corporateActionDetected) return "NONE";
  const mult = Number(telemetry.multiplierFormatted);
  return Number.isFinite(mult) && mult >= 1.5 ? "SPLIT_ADJUSTED" : "LOW_DRIFT";
}

function buildExecutionParams(
  telemetry: B20TelemetryRecord,
  recommendedAllocationBps: number,
  executionChainId: number,
  issuedAt: string,
  expiresAt: string,
): IntelExecutionParams {
  const sharePriceUsdc6 = BigInt(telemetry.impliedSharePriceUsdc6 || "0");
  const multWad = BigInt(telemetry.multiplierWad || "1000000000000000000");
  const rawTokenPriceUsdc6 =
    sharePriceUsdc6 > 0n ? (sharePriceUsdc6 * multWad) / 10n ** 18n : 0n;
  const rawUnitsPer100Usdc =
    rawTokenPriceUsdc6 > 0n ? (100_000_000n * 100_000_000n) / rawTokenPriceUsdc6 : 0n;
  const minRawOut50Bps = (rawUnitsPer100Usdc * 9950n) / 10_000n;

  return {
    network: `eip155:${DATA_SOURCE_CHAIN_ID}`,
    executionNetwork: `eip155:${executionChainId}`,
    b20Precompile: telemetry.address as Address,
    chainlinkNavFeed: telemetry.navFeed as Address,
    policyRegistry: BASE_MAINNET_POLICY_REGISTRY,
    decimals: telemetry.decimals,
    multiplierWad: telemetry.multiplierWad,
    impliedSharePriceUsdc6: telemetry.impliedSharePriceUsdc6,
    referencePriceUsdc6: telemetry.impliedSharePriceUsdc6,
    rawUnitsPer100Usdc: rawUnitsPer100Usdc.toString(),
    expectedRawOut100Usdc: rawUnitsPer100Usdc.toString(),
    minRawOut100Usdc50BpsSlippage: minRawOut50Bps.toString(),
    slippageToleranceBps: 50,
    recommendedAllocationBps,
    maxVenueSlippageBps: 100,
    quoteTimestamp: issuedAt,
    quoteExpiresAt: expiresAt,
    quoteValiditySeconds: QUOTE_VALIDITY_SECONDS,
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

  const allRankedAssets: RankedAssetEvaluation[] = scoredUniverse.map((c, i) => {
    let status: RankedAssetEvaluation["status"] = "ELIGIBLE";
    let reason = `Ranked #${i + 1} (${c.navStatus}, score ${c.compositeScore}/100)`;
    if (c.isTransfersPaused) {
      status = "REJECTED";
      reason = "Transfer feature paused on B20 precompile";
    } else if (c.navStatus === "STALE_HEARTBEAT") {
      status = "REJECTED";
      reason = `Chainlink NAV heartbeat expired (${c.navAgeSeconds}s > 86400s)`;
    } else if (c.navStatus === "OFF_HOURS_HOLD") {
      status = "ELIGIBLE";
      reason = `Off-hours Chainlink hold (${c.navAgeSeconds}s); capped to 40% sizing (WAIT gate)`;
    } else if (i === 0) {
      status = "SELECTED";
      reason = `Highest composite score (${c.compositeScore}/100) with ${c.navStatus} Chainlink NAV`;
    }

    return {
      rank: i + 1,
      ticker: c.ticker,
      company: c.company,
      compositeScore: c.compositeScore,
      freshnessScore: c.freshnessScore,
      liquidityDepthScore: c.liquidityDepthScore,
      safetyScore: c.safetyScore,
      headroomScore: c.headroomScore,
      navStatus: c.navStatus,
      impliedSharePriceUsd: c.impliedSharePriceUsd,
      status,
      reason,
    };
  });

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
    freshnessScore: self?.freshnessScore ?? 0,
    liquidityDepthScore: self?.liquidityDepthScore ?? 0,
    liquidityMetricBasis: "onchain_b20_float_mcap_proxy",
    corporateActionRisk: classifyCorporateActionRisk(target),
    ltvHeadroomScore: self?.headroomScore ?? 10,
    regime: gate.regime,
    topPickTicker: top?.ticker ?? target.ticker,
    topCandidates: scoredUniverse.slice(0, 3).map((c) => ({
      ticker: c.ticker,
      compositeScore: c.compositeScore,
      navStatus: c.navStatus,
      impliedSharePriceUsd: c.impliedSharePriceUsd,
    })),
    allRankedAssets,
    rotationAdvice,
  };
}

function buildFinancialRisk(telemetry: B20TelemetryRecord): IntelFinancialRisk {
  const baseCollateral = 1000;
  const baseDebt = 250;
  const maxLtvBps = 3000;
  const targetLtv = 0.2;
  const sharePrice = Number(telemetry.impliedSharePriceUsd);
  const validSharePrice = Number.isFinite(sharePrice) && sharePrice > 0 ? sharePrice : 0;
  const baselineUiShares = validSharePrice > 0 ? baseCollateral / validSharePrice : 0;
  // At $250 debt against $1,000 collateral (25% LTV), creditFrozen triggers when collateral drops to $833.33 (30% LTV)
  const freezeTriggerCollateral = baseDebt / (maxLtvBps / 10_000);
  const freezeTriggerSharePrice =
    baselineUiShares > 0 ? freezeTriggerCollateral / baselineUiShares : 0;

  const stressScenarios: LtvStressScenario[] = [-10, -20, -30, -40, -50].map((shockPct) => {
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

  let recommendedRiskAction: IntelFinancialRisk["recommendedRiskAction"] = "MONITOR_NORMAL";
  if (telemetry.isTransfersPaused || telemetry.navStatus === "STALE_HEARTBEAT") {
    recommendedRiskAction = "HALT_NEW_BORROWS";
  } else if (telemetry.navStatus === "OFF_HOURS_HOLD") {
    recommendedRiskAction = "HOLD_BUFFER_OFF_HOURS";
  }

  return {
    riskProfileType: "ILLUSTRATIVE_STANDARD_BASELINE",
    referenceSharePriceUsd: telemetry.impliedSharePriceUsd,
    baselineUiShares: baselineUiShares.toFixed(6),
    baselineCollateralUsd: baseCollateral.toFixed(2),
    outstandingDebtUsd: baseDebt.toFixed(2),
    currentLtvBps: 2500,
    maxLtvBps,
    creditFreezeThresholdBps: maxLtvBps,
    freezeTriggerSharePriceUsd: freezeTriggerSharePrice.toFixed(4),
    recommendedRiskAction,
    stressScenarios,
  };
}

function buildDecisionIntelligence(
  telemetry: B20TelemetryRecord,
  ranking: IntelCrossAssetRanking,
  recommendedAllocationBps: number,
  expiresAt: string,
): IntelDecisionIntelligence {
  let recommendedAction: DecisionAction = "ALLOCATE";
  let confidence = 0.92;
  let dataQuality: IntelDecisionIntelligence["dataQuality"] = "HIGH";

  if (telemetry.isTransfersPaused) {
    recommendedAction = "BLOCK";
    confidence = 0.99;
    dataQuality = "STALE_OR_PAUSED";
  } else if (telemetry.navStatus === "STALE_HEARTBEAT") {
    recommendedAction = "TRIM";
    confidence = 0.25;
    dataQuality = "STALE_OR_PAUSED";
  } else if (telemetry.navStatus === "OFF_HOURS_HOLD") {
    recommendedAction = "WAIT";
    confidence = 0.58;
    dataQuality = "DEGRADED_OFF_HOURS";
  } else if (telemetry.navAgeSeconds > 1800) {
    recommendedAction = "ALLOCATE";
    confidence = 0.84;
    dataQuality = "HIGH";
  }

  const alternative =
    ranking.allRankedAssets.find(
      (a) => a.ticker.toUpperCase() !== telemetry.ticker.toUpperCase() && a.status !== "REJECTED",
    )?.ticker ?? null;

  const riskExplanation =
    recommendedAction === "BLOCK"
      ? `Machine gate BLOCK: ${telemetry.ticker} transfers are currently paused on Base Mainnet; treasury execution halted.`
      : recommendedAction === "TRIM"
        ? `Machine gate TRIM: ${telemetry.ticker} Chainlink NAV heartbeat is stale (${telemetry.navAgeSeconds}s); halt surplus allocation and trim leveraged exposure.`
        : recommendedAction === "WAIT"
          ? `Machine gate WAIT: ${telemetry.ticker} is in OFF_HOURS_HOLD (${telemetry.navAgeSeconds}s); cap autonomous treasury sizing to ${recommendedAllocationBps / 100}% to preserve an overnight gap buffer.`
          : `Machine gate ALLOCATE: ${telemetry.ticker} has LIVE Chainlink NAV (${telemetry.navAgeSeconds}s, score ${ranking.compositeScore}/100) with multiplier ${telemetry.multiplierFormatted}x; cleared for ${recommendedAllocationBps / 100}% autonomous treasury overflow allocation.`;

  return {
    signalScope: "MACHINE_TREASURY_GATE_ONLY",
    confidenceBasis: "RULE_BASED_HEURISTIC",
    recommendedAction,
    selectedTicker:
      recommendedAction === "ALLOCATE"
        ? telemetry.ticker
        : (ranking.topPickTicker || telemetry.ticker),
    alternativeTicker: alternative,
    allocationRecommendationBps: recommendedAllocationBps,
    riskExplanation,
    invalidationConditions: [
      "Invalidate if navAgeSeconds exceeds 3600s (LIVE threshold) or 86400s (onchain maxOracleDelay).",
      `Invalidate if uiMultiplier() drifts from ${telemetry.multiplierWad} before Chainlink publishes a newer roundId.`,
      "Invalidate if B20 transfer feature (0) is paused or PolicyRegistry revokes authorization.",
      `Invalidate after quote expiry at ${expiresAt}.`,
    ],
    confidence,
    dataQuality,
  };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(",")}}`;
}

export interface SignedIntelPayload {
  schemaVersion: string;
  dataSourceChainId: number;
  executionChainId: number;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
  ticker: string;
  telemetry: B20TelemetryRecord;
  riskSummary: IntelRiskSummary;
  executionParams: IntelExecutionParams;
  crossAssetRanking: IntelCrossAssetRanking;
  financialRisk: IntelFinancialRisk;
  decisionIntelligence: IntelDecisionIntelligence;
}

export function computeIntelAttestationHash(payload: SignedIntelPayload): Hex {
  return keccak256(stringToHex(canonicalJson(payload)));
}

export async function verifyIntelAttestation(
  intelBody: {
    ticker: string;
    telemetry: B20TelemetryRecord;
    riskSummary: IntelRiskSummary;
    executionParams: IntelExecutionParams;
    crossAssetRanking: IntelCrossAssetRanking;
    financialRisk: IntelFinancialRisk;
    decisionIntelligence: IntelDecisionIntelligence;
    attestation: IntelAttestation;
  },
  expectedSigner?: Address,
  nowMs = Date.now(),
): Promise<boolean> {
  if (
    expectedSigner &&
    intelBody.attestation.signer.toLowerCase() !== expectedSigner.toLowerCase()
  ) {
    return false;
  }
  const expiresMs = Date.parse(intelBody.attestation.expiresAt);
  if (!Number.isFinite(expiresMs) || nowMs > expiresMs) {
    return false;
  }
  const expectedHash = computeIntelAttestationHash({
    schemaVersion: intelBody.attestation.schemaVersion,
    dataSourceChainId: intelBody.attestation.dataSourceChainId,
    executionChainId: intelBody.attestation.executionChainId,
    nonce: intelBody.attestation.nonce,
    issuedAt: intelBody.attestation.issuedAt,
    expiresAt: intelBody.attestation.expiresAt,
    ticker: intelBody.ticker,
    telemetry: intelBody.telemetry,
    riskSummary: intelBody.riskSummary,
    executionParams: intelBody.executionParams,
    crossAssetRanking: intelBody.crossAssetRanking,
    financialRisk: intelBody.financialRisk,
    decisionIntelligence: intelBody.decisionIntelligence,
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
    agentCycleError = sanitizePublicError(err);
    console.error("Post-settlement agent rebalance failed:", err);
  }

  const issuedMs = Date.now();
  const issuedAt = new Date(issuedMs).toISOString();
  const expiresAt = new Date(issuedMs + QUOTE_VALIDITY_SECONDS * 1000).toISOString();
  const nonce = randomUUID();

  // Score buyer intelligence objectively against 0 baseline LTV (independent of Spillway's seller treasury debt)
  const scoredUniverse = scoreB20Universe(universe, 0);
  const crossAssetRanking = buildCrossAssetRanking(telemetry, scoredUniverse);
  const selfCandidate =
    scoredUniverse.find((c) => c.ticker.toUpperCase() === asset.ticker.toUpperCase()) ?? null;
  const regimeGate = classifyRegime(selfCandidate, 0, false);
  const executionParams = buildExecutionParams(
    telemetry,
    regimeGate.maxAllocationBps,
    ctx.chainId,
    issuedAt,
    expiresAt,
  );
  const financialRisk = buildFinancialRisk(telemetry);
  const decisionIntelligence = buildDecisionIntelligence(
    telemetry,
    crossAssetRanking,
    regimeGate.maxAllocationBps,
    expiresAt,
  );
  const riskSummary = summarizeRisk(telemetry);

  const signerWallet = ctx.attestationSigner ?? ctx.agent.agentWallet;
  const signerAccount = signerWallet.account;
  let attestation: IntelAttestation | null = null;
  if (signerAccount) {
    const payloadHash = computeIntelAttestationHash({
      schemaVersion: INTEL_SCHEMA_VERSION,
      dataSourceChainId: DATA_SOURCE_CHAIN_ID,
      executionChainId: ctx.chainId,
      nonce,
      issuedAt,
      expiresAt,
      ticker: asset.ticker,
      telemetry,
      riskSummary,
      executionParams,
      crossAssetRanking,
      financialRisk,
      decisionIntelligence,
    });
    const signature = await signerWallet.signMessage({
      account: signerAccount,
      message: { raw: payloadHash },
    });
    attestation = {
      schemaVersion: INTEL_SCHEMA_VERSION,
      scheme: "eip191-keccak256",
      dataSourceChainId: DATA_SOURCE_CHAIN_ID,
      executionChainId: ctx.chainId,
      nonce,
      signer: signerAccount.address,
      issuedAt,
      expiresAt,
      payloadHash,
      signature,
    };
  }

  const paymentResponseHeader = encodePaymentResponseHeader(settleResult);

  return Response.json(
    {
      schemaVersion: INTEL_SCHEMA_VERSION,
      tier: "PAID_EXECUTION_INTEL_V3",
      chainId: ctx.chainId,
      ticker: asset.ticker,
      priceUsdc: formatUnits(BigInt(ctx.priceUsdcAtomic), 6),
      telemetry,
      riskSummary,
      executionParams,
      crossAssetRanking,
      financialRisk,
      ltvStressMatrix: financialRisk.stressScenarios,
      decisionIntelligence,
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
