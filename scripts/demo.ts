import { fetchAllB20Telemetry } from "../src/b20/telemetry.js";

async function main() {
  console.log("=== SPILLWAY — LIVE BASE MAINNET B20 + CHAINLINK NAV TELEMETRY ===\n");
  const assets = await fetchAllB20Telemetry();

  for (const a of assets) {
    const splitTag = a.corporateActionDetected ? ` [CORP ACTION ${a.multiplierFormatted}x]` : "";
    console.log(
      `${a.ticker.padEnd(7)} | NAV $${a.tokenNavUsd.padStart(9)} | Share $${a.impliedSharePriceUsd.padStart(9)} | ${a.navStatus.padEnd(15)} | Supply ${a.uiShares}${splitTag}`,
    );
  }

  console.log("\n=== GOLDEN PATH VERIFICATION ===");
  console.log("Run `npm test` to execute all 23 Red-to-Green contract, strategist, x402 EIP-3009, ERC-8021, API, and live telemetry tests (plus `npm run demo:ai`).");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
