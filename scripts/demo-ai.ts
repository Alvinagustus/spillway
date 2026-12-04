import { parseUnits, type Address } from "viem";
import {
  createEnvLlmAdvisor,
  decideOverflowStrategy,
  serializeStrategyDecision,
  type RegisteredVaultAsset,
} from "../src/agent/strategist.js";
import { fetchAllB20Telemetry } from "../src/b20/telemetry.js";

async function main() {
  const advisor = createEnvLlmAdvisor();
  console.log("=== SPILLWAY — LIVE 10-ASSET B20 AI STRATEGIST PROBE ===\n");
  console.log(
    advisor
      ? `LLM Advisor: ENABLED (model=${process.env.STRATEGIST_LLM_MODEL?.trim() || "gpt-4o-mini"})`
      : "LLM Advisor: NOT CONFIGURED (running deterministic quant-v2 fallback; set STRATEGIST_LLM_BASE_URL, STRATEGIST_LLM_API_KEY, STRATEGIST_LLM_MODEL to enable)",
  );

  const universe = await fetchAllB20Telemetry();
  const byTicker = new Map(universe.map((a) => [a.ticker, a]));

  const registeredAssets: RegisteredVaultAsset[] = (["NVDAc", "SNDKc", "TSLAc"] as const).map(
    (sym, idx) => {
      const live = byTicker.get(sym);
      return {
        asset: `0x000000000000000000000000000000000000000${idx + 1}` as Address,
        oracle: `0x00000000000000000000000000000000000000a${idx + 1}` as Address,
        symbol: sym,
        rawBalanceRaw: 0n,
        uiSharesRaw: 0n,
        collateralValueUsdcRaw: 0n,
        impliedSharePriceUsdcRaw: BigInt(live?.impliedSharePriceUsdc6 ?? "150000000"),
        oracleUpdatedAt: Math.floor(Date.now() / 1000) - (live?.navAgeSeconds ?? 60),
        oracleStale: live?.navStatus === "STALE_HEARTBEAT",
        multiplierStale: false,
        paused: live?.isTransfersPaused ?? false,
      };
    },
  );

  const decision = await decideOverflowStrategy({
    universe,
    registeredAssets,
    investableSurplusRaw: parseUnits("100", 6),
    currentLtvBps: 0,
    creditFrozen: false,
    llmAdvisor: advisor,
  });

  console.log("\n=== STRATEGY DECISION (SAFE-CLAMPED) ===");
  console.log(JSON.stringify(serializeStrategyDecision(decision), null, 2));
}

main().catch((err) => {
  console.error("demo:ai failed:", err);
  process.exit(1);
});
