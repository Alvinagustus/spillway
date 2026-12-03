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
import type { Address, Hex, PublicClient, WalletClient } from "viem";
import type { AgentCycleReport, SpillwayAgentController } from "../agent/controller.js";
import { findB20Asset } from "../b20/registry.js";
import { fetchTickerTelemetry, type B20TelemetryRecord } from "../b20/telemetry.js";
import { NON_US_DISCLOSURE } from "../compliance/gate.js";

export interface IntelServiceContext {
  chainId: number;
  usdcAddress: Address;
  treasuryAddress: Address;
  priceUsdcAtomic: string;
  publicClient: PublicClient;
  facilitatorWallet: WalletClient;
  agent: SpillwayAgentController;
  fetchTelemetry?: (ticker: string) => Promise<B20TelemetryRecord>;
}

export interface IntelRiskSummary {
  corporateActionActive: boolean;
  multiplierDriftBps: string;
  navStatus: B20TelemetryRecord["navStatus"];
  transfersPaused: boolean;
  recommendedTreasuryMode: "NORMAL_OVERFLOW" | "CAUTION_NAV_STALE" | "HALT_PAUSED";
}

function createEvmFacilitator(
  chainId: number,
  publicClient: PublicClient,
  facilitatorWallet: WalletClient,
): x402Facilitator {
  const account = facilitatorWallet.account;
  if (!account) {
    throw new Error("Facilitator wallet account is required");
  }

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
      description: `Spillway Live B20 & Chainlink NAV Intelligence for ${ticker}`,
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
  const facilitator = createEvmFacilitator(
    ctx.chainId,
    ctx.publicClient,
    ctx.facilitatorWallet,
  );

  const verifyResult = await facilitator.verify(payload, requirement);
  if (!verifyResult.isValid) {
    const reason = verifyResult.invalidReason ?? "Payment verification failed";
    const pr = buildPaymentRequired(request.url, asset.ticker, ctx, reason);
    return paymentRequiredResponse(pr, reason);
  }

  const settleResult = await facilitator.settle(payload, requirement);
  if (!settleResult.success) {
    const reason = settleResult.errorReason ?? "Onchain settlement failed";
    const pr = buildPaymentRequired(request.url, asset.ticker, ctx, reason);
    return paymentRequiredResponse(pr, reason);
  }

  const agentCycle: AgentCycleReport = await ctx.agent.settleAndRebalance(
    `x402:${asset.ticker}:${Date.now()}`,
  );
  const telemetry = await (ctx.fetchTelemetry ?? fetchTickerTelemetry)(asset.ticker);
  const riskSummary = summarizeRisk(telemetry);

  const paymentResponseHeader = encodePaymentResponseHeader(settleResult);
  return Response.json(
    {
      ticker: asset.ticker,
      telemetry,
      riskSummary,
      settlement: {
        success: settleResult.success,
        transaction: settleResult.transaction,
        network: settleResult.network,
        payer: settleResult.payer ?? verifyResult.payer ?? null,
      },
      agentCycle: {
        builderCode: agentCycle.builderCode,
        actions: agentCycle.actions,
        beforeHealth: serializeHealth(agentCycle.beforeHealth),
        afterHealth: serializeHealth(agentCycle.afterHealth),
      },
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

function serializeHealth(h: AgentCycleReport["afterHealth"]) {
  return {
    operatingReserve: h.operatingReserve,
    operatingReserveFloor: h.operatingReserveFloor,
    investableSurplus: h.investableSurplus,
    b20RawBalance: h.b20RawBalance,
    b20UiShares: h.b20UiShares,
    collateralValueUsdc: h.collateralValueUsdc,
    debtUsdc: h.debtUsdc,
    currentLtvBps: h.currentLtvBps,
    maxLtvBps: h.maxLtvBps,
    referencePriceUsdc: h.referencePriceUsdc,
    priceStale: h.priceStale,
    creditFrozen: h.creditFrozen,
  };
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
