import { metric } from "@vercel/functions";
import { parseAbiItem } from "viem";
import { serializeHealth, serializePortfolio } from "../src/agent/controller.js";
import { NON_US_DISCLOSURE } from "../src/compliance/gate.js";
import { loadSpillwayRuntime } from "../src/server/runtime.js";
import { sanitizePublicError } from "../src/server/sanitizeError.js";

const REVENUE_ROUTED_EVENT = parseAbiItem(
  "event RevenueRouted(uint256 indexed totalAmount, uint256 toReserve, uint256 toDebtRepayment, uint256 toSurplus, bytes32 indexed memo)",
);
const OVERFLOW_INVESTED_EVENT = parseAbiItem(
  "event OverflowInvested(address indexed b20Asset, uint256 usdcSpent, uint256 b20RawBought, uint256 b20UiSharesBought, bytes32 indexed memo)",
);

export async function GET() {
  const startedAt = performance.now();
  let outcome = "success";

  try {
    const runtime = await loadSpillwayRuntime();
    const [health, portfolio] = await Promise.all([
      runtime.agent.readHealth(),
      runtime.agent.readPortfolio(),
    ]);

    let revenueRoutedCount = 0;
    let overflowInvestedCount = 0;
    let latestTxHashes: (`0x${string}` | null)[] = [];

    try {
      const latestBlock = await runtime.publicClient.getBlockNumber();
      const fromBlock = latestBlock > 2_000n ? latestBlock - 2_000n : 0n;
      const [revenueLogs, investLogs] = await Promise.all([
        runtime.publicClient.getLogs({
          address: runtime.treasuryAddress,
          event: REVENUE_ROUTED_EVENT,
          fromBlock,
          toBlock: latestBlock,
        }),
        runtime.publicClient.getLogs({
          address: runtime.treasuryAddress,
          event: OVERFLOW_INVESTED_EVENT,
          fromBlock,
          toBlock: latestBlock,
        }),
      ]);
      revenueRoutedCount = revenueLogs.length;
      overflowInvestedCount = investLogs.length;
      latestTxHashes = [...revenueLogs, ...investLogs]
        .sort((a, b) => {
          const bnDiff = Number((a.blockNumber ?? 0n) - (b.blockNumber ?? 0n));
          return bnDiff !== 0 ? bnDiff : Number((a.logIndex ?? 0) - (b.logIndex ?? 0));
        })
        .slice(-10)
        .reverse()
        .map((l) => l.transactionHash);
    } catch (logErr) {
      console.error("Treasury getLogs window failed (non-fatal):", logErr);
    }

    return Response.json(
      {
        chainId: runtime.chainId,
        treasuryAddress: runtime.treasuryAddress,
        usdcAddress: runtime.usdcAddress,
        b20Address: runtime.b20Address,
        navOracleAddress: runtime.navOracleAddress,
        venueAddress: runtime.venueAddress,
        builderCode: runtime.agent.builderCode,
        health: serializeHealth(health),
        portfolio: serializePortfolio(portfolio),
        recentEvents: {
          revenueRoutedCount,
          overflowInvestedCount,
          latestTxHashes,
        },
        complianceNotice: NON_US_DISCLOSURE,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    outcome = "error";
    console.error("Failed to read SpillwayTreasury state:", err);
    return Response.json(
      {
        error: "Treasury runtime unavailable",
        detail: sanitizePublicError(err),
        complianceNotice: NON_US_DISCLOSURE,
      },
      { status: 503 },
    );
  } finally {
    metric("treasury.health.read", 1, { outcome });
    metric("treasury.health.duration_ms", performance.now() - startedAt, { outcome });
  }
}
