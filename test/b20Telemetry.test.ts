import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fetchAllB20Telemetry, fetchTickerTelemetry } from "../src/b20/telemetry.js";

describe("Live Base Mainnet B20 + Chainlink NAV Telemetry", () => {
  it("fetches all 10 live B20 precompiles + Chainlink NAV feeds in one multicall", async () => {
    const records = await fetchAllB20Telemetry();
    assert.equal(records.length, 10);

    for (const r of records) {
      assert.equal(r.decimals, 8, `${r.ticker} must have 8 decimals`);
      assert.ok(BigInt(r.rawSupply) > 0n, `${r.ticker} must have non-zero supply`);
      assert.ok(BigInt(r.uiSupply) >= BigInt(r.rawSupply), `${r.ticker} uiSupply must be >= rawSupply`);
      assert.equal(r.isTransfersPaused, false, `${r.ticker} transfers should not be paused`);
      assert.ok(Array.isArray(r.pausedFeatures), `${r.ticker} pausedFeatures must be array`);
      assert.equal(r.pausedFeatures.length, 0, `${r.ticker} should have 0 paused features`);
      assert.ok(Number(r.tokenNavUsd) > 0, `${r.ticker} tokenNavUsd must be > 0`);
      assert.ok(Number(r.impliedSharePriceUsd) > 0, `${r.ticker} impliedSharePriceUsd must be > 0`);
      assert.ok(BigInt(r.impliedSharePriceUsdc6) > 0n, `${r.ticker} impliedSharePriceUsdc6 must be > 0`);
      assert.ok(["LIVE", "OFF_HOURS_HOLD", "STALE_HEARTBEAT"].includes(r.navStatus));
    }

    const sndk = records.find((r) => r.ticker === "SNDKc");
    assert.ok(sndk, "SNDKc must exist");
    assert.ok(Number(sndk.multiplierFormatted) >= 8, `Expected SNDKc 8.0x split, got ${sndk.multiplierFormatted}`);
    assert.ok(
      Number(sndk.tokenNavUsd) > Number(sndk.impliedSharePriceUsd) * 7,
      `Expected SNDKc tokenNavUsd (${sndk.tokenNavUsd}) ~8x impliedSharePriceUsd (${sndk.impliedSharePriceUsd})`,
    );

    const nvda = await fetchTickerTelemetry("NVDAc");
    assert.equal(nvda.onchainSymbol, "NVDAc");
    assert.equal(nvda.corporateActionDetected, true);
    assert.ok(Number(nvda.tokenNavUsd) > 0);
  });
});
