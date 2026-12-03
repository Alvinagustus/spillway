import { metric } from "@vercel/functions";
import { parseUnits } from "viem";
import { serializeHealth, TREASURY_ABI } from "../../src/agent/controller.js";
import { fetchTickerTelemetry } from "../../src/b20/telemetry.js";
import { enforceNonUsExecution, NON_US_DISCLOSURE } from "../../src/compliance/gate.js";
import { loadSpillwayRuntime, type SpillwayRuntime } from "../../src/server/runtime.js";
import { handlePaidIntelRequest, payAndFetchIntel } from "../../src/x402/intelService.js";

type DemoActionType =
  | "buy_intel_x402"
  | "spend_operating_cost"
  | "draw_working_capital"
  | "simulate_illegal_reserve_spend"
  | "crash_collateral_price"
  | "restore_collateral_price";

export interface DemoActionDeps {
  getBaseReferencePriceUsdc6?: () => Promise<bigint>;
}

function parseBoundedDemoUsdc(raw: unknown, fallback: string): bigint | null {
  if (raw !== undefined && typeof raw !== "string" && typeof raw !== "number") {
    return null;
  }
  const input = (raw === undefined ? fallback : String(raw)).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(input)) return null;
  const num = Number(input);
  if (!Number.isFinite(num) || num < 1 || num > 25) return null;
  return parseUnits(input, 6);
}

async function resolveBasePriceUsdc6(deps?: DemoActionDeps): Promise<bigint> {
  if (deps?.getBaseReferencePriceUsdc6) {
    return deps.getBaseReferencePriceUsdc6();
  }
  const envPrice = process.env.BASE_REFERENCE_PRICE_USDC?.trim();
  if (envPrice && /^\d+$/.test(envPrice) && BigInt(envPrice) > 0n) {
    return BigInt(envPrice);
  }
  const live = await fetchTickerTelemetry("NVDAc");
  return BigInt(live.impliedSharePriceUsdc6);
}

export async function executeDemoAction(
  request: Request,
  runtime: SpillwayRuntime,
  deps?: DemoActionDeps,
): Promise<Response> {
  const blocked = enforceNonUsExecution(request);
  if (blocked) return blocked;

  const expectedToken = process.env.DEMO_ACTION_TOKEN?.trim();
  if (expectedToken) {
    const auth = request.headers.get("authorization") ?? "";
    if (auth !== `Bearer ${expectedToken}`) {
      return Response.json({ error: "Unauthorized demo action" }, { status: 401 });
    }
  }

  let body: {
    action?: DemoActionType;
    ticker?: string;
    amountUsdc?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON request body" }, { status: 400 });
  }
  if (!body || typeof body !== "object") {
    return Response.json({ error: "Request body must be a JSON object" }, { status: 400 });
  }
  const action = body.action;

  if (action === "buy_intel_x402") {
    if (!runtime.demoPayerAccount) {
      return Response.json(
        { error: "DEMO_PAYER_PRIVATE_KEY is not configured for 1-click buyer" },
        { status: 503 },
      );
    }
    if (body.ticker !== undefined && typeof body.ticker !== "string") {
      return Response.json({ error: "ticker must be a string" }, { status: 400 });
    }
    const ticker = body.ticker || "NVDAc";
    const intelUrl = new URL(`/api/intel/${encodeURIComponent(ticker)}`, request.url).toString();
    const result = await payAndFetchIntel({
      url: intelUrl,
      payerAccount: runtime.demoPayerAccount,
      publicClient: runtime.publicClient,
      fetchFn: (req) => handlePaidIntelRequest(req, ticker, runtime.intelContext),
    });
    return Response.json({ action, status: result.status, result: result.body });
  }

  if (action === "spend_operating_cost") {
    const amount = parseBoundedDemoUsdc(body.amountUsdc, "5");
    if (amount === null) {
      return Response.json(
        { error: "amountUsdc must be between 1 and 25 USDC" },
        { status: 400 },
      );
    }
    const record = await runtime.agent.spendOperatingCost(
      runtime.demoVendorAddress,
      amount,
      `demo:opex:${Date.now()}`,
    );
    return Response.json({
      action,
      record,
      health: serializeHealth(await runtime.agent.readHealth()),
      complianceNotice: NON_US_DISCLOSURE,
    });
  }

  if (action === "draw_working_capital") {
    const healthBefore = await runtime.agent.readHealth();
    const record = await runtime.agent.ensureWorkingCapital(
      healthBefore.operatingReserveFloorRaw,
      `demo:wc:${Date.now()}`,
    );
    if (!record) {
      return Response.json(
        {
          error:
            "Working capital unavailable: either operating reserve already meets floor or B20 collateral LTV headroom is exhausted.",
          health: serializeHealth(healthBefore),
          complianceNotice: NON_US_DISCLOSURE,
        },
        { status: 409 },
      );
    }
    return Response.json({
      action,
      record,
      health: serializeHealth(await runtime.agent.readHealth()),
      complianceNotice: NON_US_DISCLOSURE,
    });
  }

  if (action === "simulate_illegal_reserve_spend") {
    const amount = parseBoundedDemoUsdc(body.amountUsdc, "10");
    if (amount === null) {
      return Response.json(
        { error: "amountUsdc must be between 1 and 25 USDC" },
        { status: 400 },
      );
    }
    const proof = await runtime.agent.simulateIllegalReserveSpend(amount);
    return Response.json({
      action,
      proof,
      complianceNotice: NON_US_DISCLOSURE,
    });
  }

  if (action === "crash_collateral_price" || action === "restore_collateral_price") {
    if (!runtime.ownerWallet?.account) {
      return Response.json({ error: "DEPLOYER_PRIVATE_KEY not configured" }, { status: 503 });
    }
    const basePrice = await resolveBasePriceUsdc6(deps);
    // Idempotent target: never compounds on repeated clicks
    const nextPrice =
      action === "crash_collateral_price" ? (basePrice * 60n) / 100n : basePrice;

    const txHash = await runtime.ownerWallet.writeContract({
      account: runtime.ownerWallet.account,
      chain: runtime.ownerWallet.chain,
      address: runtime.treasuryAddress,
      abi: TREASURY_ABI,
      functionName: "setReferencePrice",
      args: [nextPrice],
    });
    const receipt = await runtime.publicClient.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== "success") {
      throw new Error(`setReferencePrice reverted onchain (${txHash})`);
    }

    return Response.json({
      action,
      txHash,
      health: serializeHealth(await runtime.agent.readHealth()),
      complianceNotice: NON_US_DISCLOSURE,
    });
  }

  return Response.json({ error: `Unsupported demo action: ${String(action)}` }, { status: 400 });
}

export async function POST(request: Request) {
  const startedAt = performance.now();
  let outcome = "success";

  const blocked = enforceNonUsExecution(request);
  if (blocked) {
    metric("demo.action", 1, { outcome: "blocked_jurisdiction" });
    return blocked;
  }

  const expectedToken = process.env.DEMO_ACTION_TOKEN?.trim();
  if (expectedToken) {
    const auth = request.headers.get("authorization") ?? "";
    if (auth !== `Bearer ${expectedToken}`) {
      metric("demo.action", 1, { outcome: "unauthorized" });
      return Response.json({ error: "Unauthorized demo action" }, { status: 401 });
    }
  }

  try {
    const runtime = await loadSpillwayRuntime();
    const res = await executeDemoAction(request, runtime);
    if (res.status >= 400) outcome = `http_${res.status}`;
    return res;
  } catch (err) {
    outcome = "error";
    console.error("Demo action failed:", err);
    return Response.json(
      {
        error: "Demo action failed",
        detail: err instanceof Error ? err.message : String(err),
      },
      { status: 500 },
    );
  } finally {
    metric("demo.action", 1, { outcome });
    metric("demo.action.duration_ms", performance.now() - startedAt, { outcome });
  }
}
