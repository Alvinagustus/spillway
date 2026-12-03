import { metric } from "@vercel/functions";
import { parseUnits } from "viem";
import { TREASURY_ABI } from "../../src/agent/controller.js";
import { enforceNonUsExecution, NON_US_DISCLOSURE } from "../../src/compliance/gate.js";
import { loadSpillwayRuntime } from "../../src/server/runtime.js";
import { handlePaidIntelRequest, payAndFetchIntel } from "../../src/x402/intelService.js";

type DemoActionType =
  | "buy_intel_x402"
  | "spend_operating_cost"
  | "draw_working_capital"
  | "simulate_illegal_reserve_spend"
  | "crash_collateral_price"
  | "restore_collateral_price";

export async function POST(request: Request) {
  const startedAt = performance.now();
  let outcome = "success";

  const blocked = enforceNonUsExecution(request);
  if (blocked) {
    metric("demo.action", 1, { outcome: "blocked_jurisdiction" });
    return blocked;
  }

  try {
    const body = (await request.json()) as {
      action?: DemoActionType;
      ticker?: string;
      amountUsdc?: string;
    };
    const runtime = await loadSpillwayRuntime();
    const action = body.action;

    if (action === "buy_intel_x402") {
      if (!runtime.demoPayerAccount) {
        return Response.json(
          { error: "DEMO_PAYER_PRIVATE_KEY is not configured for 1-click buyer" },
          { status: 503 },
        );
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
      const amount = parseUnits(body.amountUsdc || "10", 6);
      const record = await runtime.agent.spendOperatingCost(
        runtime.demoVendorAddress,
        amount,
        `demo:opex:${Date.now()}`,
      );
      return Response.json({
        action,
        record,
        health: await runtime.agent.readHealth(),
        complianceNotice: NON_US_DISCLOSURE,
      });
    }

    if (action === "draw_working_capital") {
      const targetFloor = (await runtime.agent.readHealth()).operatingReserveFloorRaw;
      const record = await runtime.agent.ensureWorkingCapital(
        targetFloor,
        `demo:wc:${Date.now()}`,
      );
      return Response.json({
        action,
        record,
        health: await runtime.agent.readHealth(),
        complianceNotice: NON_US_DISCLOSURE,
      });
    }

    if (action === "simulate_illegal_reserve_spend") {
      const amount = parseUnits(body.amountUsdc || "10", 6);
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
      const current = await runtime.agent.readHealth();
      const currentRaw = parseUnits(current.referencePriceUsdc, 6);
      const nextPrice =
        action === "crash_collateral_price"
          ? (currentRaw * 60n) / 100n
          : (currentRaw * 100n) / 60n;
      const txHash = await runtime.ownerWallet.writeContract({
        account: runtime.ownerWallet.account,
        chain: runtime.ownerWallet.chain,
        address: runtime.treasuryAddress,
        abi: TREASURY_ABI,
        functionName: "setReferencePrice",
        args: [nextPrice],
      });
      await runtime.publicClient.waitForTransactionReceipt({ hash: txHash });
      return Response.json({
        action,
        txHash,
        health: await runtime.agent.readHealth(),
        complianceNotice: NON_US_DISCLOSURE,
      });
    }

    outcome = "invalid_action";
    return Response.json({ error: `Unsupported demo action: ${String(action)}` }, { status: 400 });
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
