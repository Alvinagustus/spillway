import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseUnits, type Address } from "viem";
import {
  decideOverflowStrategy,
  scoreB20Universe,
  type RegisteredVaultAsset,
} from "../src/agent/strategist.js";
import type { B20TelemetryRecord } from "../src/b20/telemetry.js";

function makeTelemetry(overrides: Partial<B20TelemetryRecord> & { ticker: string }): B20TelemetryRecord {
  const { ticker, ...rest } = overrides;
  return {
    ticker,
    company: rest.company ?? ticker,
    address: rest.address ?? "0xb20000000000000000000078ee7ce2fE4908108C",
    navFeed: rest.navFeed ?? "0x04689a41629776563E6822F76f2e57D148d28513",
    onchainSymbol: ticker,
    decimals: 8,
    rawSupply: "1000000000000",
    rawShares: "10000.0000",
    uiSupply: "1000000000000",
    uiShares: "10000.0000",
    multiplierWad: "1000000000000000000",
    multiplierFormatted: "1.00000000",
    corporateActionDetected: false,
    driftBps: "0.00",
    pausedFeatures: [],
    isTransfersPaused: false,
    tokenNavUsd: "150.0000",
    impliedSharePriceUsd: "150.0000",
    impliedSharePriceUsdc6: "150000000",
    marketCapUsd: "10000000.00",
    navUpdatedAt: new Date().toISOString(),
    navAgeSeconds: 120,
    navStatus: "LIVE",
    fetchedAt: new Date().toISOString(),
    ...rest,
  };
}

function makeRegistered(symbol: string, asset: Address, overrides?: Partial<RegisteredVaultAsset>): RegisteredVaultAsset {
  return {
    asset,
    oracle: "0x0000000000000000000000000000000000000099" as Address,
    symbol,
    rawBalanceRaw: 0n,
    uiSharesRaw: 0n,
    collateralValueUsdcRaw: 0n,
    impliedSharePriceUsdcRaw: parseUnits("150", 6),
    oracleUpdatedAt: Math.floor(Date.now() / 1000),
    oracleStale: false,
    multiplierStale: false,
    paused: false,
    ...overrides,
  };
}

describe("Multi-Asset B20 Strategist — Intel-Driven Sizing & LLM Safety Clamping", () => {
  const NVDA_ADDR = "0x0000000000000000000000000000000000000001" as Address;
  const SNDK_ADDR = "0x0000000000000000000000000000000000000002" as Address;
  const TSLA_ADDR = "0x0000000000000000000000000000000000000003" as Address;

  it("rotates away from OFF_HOURS_HOLD/PAUSED assets to the highest-scoring LIVE registered B20 asset", async () => {
    const universe = [
      makeTelemetry({ ticker: "NVDAc", navStatus: "OFF_HOURS_HOLD", navAgeSeconds: 18_000, marketCapUsd: "11000000.00" }),
      makeTelemetry({ ticker: "SNDKc", navStatus: "LIVE", navAgeSeconds: 300, marketCapUsd: "15000000.00", corporateActionDetected: true }),
      makeTelemetry({ ticker: "TSLAc", navStatus: "LIVE", navAgeSeconds: 100, isTransfersPaused: true }),
    ];
    const registered = [
      makeRegistered("NVDAc", NVDA_ADDR),
      makeRegistered("SNDKc", SNDK_ADDR),
      makeRegistered("TSLAc", TSLA_ADDR, { paused: true }),
    ];

    const ranked = scoreB20Universe(universe, 0);
    assert.equal(ranked[0].ticker, "SNDKc");
    assert.equal(ranked.find((r) => r.ticker === "TSLAc")?.compositeScore, 0);

    const decision = await decideOverflowStrategy({
      universe,
      registeredAssets: registered,
      investableSurplusRaw: parseUnits("100", 6),
      currentLtvBps: 0,
      creditFrozen: false,
      preferredTicker: "NVDAc",
    });

    assert.equal(decision.selectedTicker, "SNDKc");
    assert.equal(decision.selectedB20Address, SNDK_ADDR);
    assert.equal(decision.regime, "AGGRESSIVE_ACCUMULATE");
    assert.equal(decision.allocationBps, 10_000);
    assert.equal(decision.plannedSpendUsdc, "100");
  });

  it("sizes down to 40% during CAUTION_OFF_HOURS and retains 60% USDC overnight gap buffer", async () => {
    const universe = [
      makeTelemetry({ ticker: "NVDAc", navStatus: "OFF_HOURS_HOLD", navAgeSeconds: 20_000 }),
    ];
    const registered = [makeRegistered("NVDAc", NVDA_ADDR)];

    const decision = await decideOverflowStrategy({
      universe,
      registeredAssets: registered,
      investableSurplusRaw: parseUnits("100", 6),
      currentLtvBps: 0,
      creditFrozen: false,
    });

    assert.equal(decision.regime, "CAUTION_OFF_HOURS");
    assert.equal(decision.allocationBps, 4000);
    assert.equal(decision.plannedSpendUsdc, "40");
    assert.equal(decision.retainedBufferUsdc, "60");

    // Second consecutive cycle during OFF_HOURS_HOLD preserves the prior 60 USDC retained buffer
    const secondCycle = await decideOverflowStrategy({
      universe,
      registeredAssets: registered,
      investableSurplusRaw: parseUnits("60", 6),
      retainedBufferFloorRaw: parseUnits("60", 6),
      currentLtvBps: 0,
      creditFrozen: false,
    });
    assert.equal(secondCycle.plannedSpendUsdcRaw, 0n);
    assert.equal(secondCycle.retainedBufferUsdc, "60");
  });

  it("fails closed (HALT_DEFENSIVE, 0 spend) when live market telemetry universe is empty", async () => {
    const registered = [makeRegistered("NVDAc", NVDA_ADDR)];
    const decision = await decideOverflowStrategy({
      universe: [],
      registeredAssets: registered,
      investableSurplusRaw: parseUnits("100", 6),
      currentLtvBps: 0,
      creditFrozen: false,
    });
    assert.equal(decision.regime, "HALT_DEFENSIVE");
    assert.equal(decision.plannedSpendUsdcRaw, 0n);
    assert.equal(decision.selectedTicker, null);
  });

  it("halts allocation (0%) when STALE_HEARTBEAT or creditFrozen is active", async () => {
    const universe = [
      makeTelemetry({ ticker: "NVDAc", navStatus: "STALE_HEARTBEAT", navAgeSeconds: 120_000 }),
    ];
    const registered = [makeRegistered("NVDAc", NVDA_ADDR)];

    const decision = await decideOverflowStrategy({
      universe,
      registeredAssets: registered,
      investableSurplusRaw: parseUnits("100", 6),
      currentLtvBps: 0,
      creditFrozen: false,
    });

    assert.equal(decision.regime, "HALT_DEFENSIVE");
    assert.equal(decision.allocationBps, 0);
    assert.equal(decision.plannedSpendUsdcRaw, 0n);
    assert.equal(decision.retainedBufferUsdc, "100");
  });

  it("clamps an over-aggressive or hallucinating LLM advisor to quantitative risk bounds", async () => {
    const universe = [
      makeTelemetry({ ticker: "NVDAc", navStatus: "OFF_HOURS_HOLD", navAgeSeconds: 14_000 }),
      makeTelemetry({ ticker: "TSLAc", navStatus: "LIVE", isTransfersPaused: true }),
    ];
    const registered = [
      makeRegistered("NVDAc", NVDA_ADDR),
      makeRegistered("TSLAc", TSLA_ADDR, { paused: true }),
    ];

    const decision = await decideOverflowStrategy({
      universe,
      registeredAssets: registered,
      investableSurplusRaw: parseUnits("100", 6),
      currentLtvBps: 0,
      creditFrozen: false,
      llmAdvisor: async () => ({
        selectedTicker: "TSLAc", // Paused! Must be rejected
        allocationBps: 10_000, // 100% during OFF_HOURS_HOLD! Must be clamped to 4000
        thesis: "YOLO 100% into paused TSLA",
      }),
    });

    assert.equal(decision.mode, "llm-clamped-v2");
    assert.equal(decision.llmClamped, true);
    assert.equal(decision.selectedTicker, "NVDAc");
    assert.equal(decision.allocationBps, 4000);
    assert.equal(decision.plannedSpendUsdc, "40");
  });
});
