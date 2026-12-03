import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fetchAllB20Telemetry, fetchTickerTelemetry } from "../src/b20/telemetry.js";

describe("Live Base Mainnet B20 Telemetry (Batched Multicall + BigInt)", () => {
  it("fetches all 10 live B20 precompiles in one multicall with BigInt precision and pause status", async () => {
    const records = await fetchAllB20Telemetry();
    assert.equal(records.length, 10);

    for (const r of records) {
      assert.equal(r.decimals, 8, `${r.ticker} must have 8 decimals`);
      assert.ok(BigInt(r.rawSupply) > 0n, `${r.ticker} must have non-zero supply`);
      assert.ok(BigInt(r.uiSupply) >= BigInt(r.rawSupply), `${r.ticker} uiSupply must be >= rawSupply`);
      assert.equal(r.isTransfersPaused, false, `${r.ticker} transfers should not be paused`);
      assert.ok(Array.isArray(r.pausedFeatures), `${r.ticker} pausedFeatures must be array`);
      assert.equal(r.pausedFeatures.length, 0, `${r.ticker} should have 0 paused features`);
      assert.match(r.multiplierFormatted, /^\d+\.\d{8}$/);
      assert.match(r.driftBps, /^\d+\.\d{2}$/);
    }

    const sndk = records.find((r) => r.ticker === "SNDKc");
    assert.ok(sndk, "SNDKc must exist");
    assert.ok(Number(sndk.multiplierFormatted) >= 8, `Expected SNDKc 8.0x split, got ${sndk.multiplierFormatted}`);
    assert.equal(sndk.corporateActionDetected, true);

    const nvda = await fetchTickerTelemetry("NVDAc");
    assert.equal(nvda.onchainSymbol, "NVDAc");
    assert.equal(nvda.corporateActionDetected, true);
    assert.ok(Number(nvda.driftBps) > 0, `Expected NVDAc driftBps > 0, got ${nvda.driftBps}`);
  });
});
