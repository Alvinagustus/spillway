import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fetchAllB20Telemetry, fetchTickerTelemetry } from "../src/b20/telemetry.js";

describe("Live Base Mainnet B20 Telemetry", () => {
  it("fetches all 10 live B20 precompiles with 8 decimals and active multipliers", async () => {
    const records = await fetchAllB20Telemetry();
    assert.equal(records.length, 10);

    for (const r of records) {
      assert.equal(r.decimals, 8, `${r.ticker} must have 8 decimals`);
      assert.ok(r.rawShares > 0, `${r.ticker} must have non-zero supply`);
      assert.ok(r.multiplierFloat >= 1, `${r.ticker} multiplier must be >= 1`);
    }

    const sndk = records.find((r) => r.ticker === "SNDKc");
    assert.ok(sndk, "SNDKc must exist");
    assert.ok(sndk.multiplierFloat >= 8, `Expected SNDKc 8.0x split, got ${sndk.multiplierFloat}`);
    assert.equal(sndk.corporateActionDetected, true);

    const nvda = await fetchTickerTelemetry("NVDAc");
    assert.equal(nvda.onchainSymbol, "NVDAc");
    assert.ok(nvda.multiplierFloat > 1, `Expected NVDAc multiplier > 1, got ${nvda.multiplierFloat}`);
  });
});
