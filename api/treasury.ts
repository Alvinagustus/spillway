import { metric } from "@vercel/functions";
import { parseAbiItem } from "viem";
import { NON_US_DISCLOSURE } from "../src/compliance/gate.js";
import { loadSpillwayRuntime } from "../src/server/runtime.js";

const REVENUE_ROUTED_EVENT = parseAbiItem(
  "event RevenueRouted(uint256 indexed totalAmount, uint256 toReserve, uint256 toDebtRepayment, uint256 toSurplus, bytes32 indexed memo)",
);
const OVERFLOW_INVESTED_EVENT = parseAbiItem(
  "event OverflowInvested(uint256 usdcSpent, uint256 b20RawBought, uint256 b20UiSharesBought, bytes32 indexed memo)",
);

export async function GET() {
  const startedAt = performance.now();
  let outcome = "success";

  try {
    const runtime = await loadSpillwayRuntime();
    const health = await runtime.agent.readHealth();
    const latestBlock = await runtime.publicClient.getBlockNumber();
    const fromBlock = latestBlock > 5_000n ? latestBlock - 5_000n : 0n;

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

    return Response.json(
      {
        chainId: runtime.chainId,
        treasuryAddress: runtime.treasuryAddress,
        usdcAddress: runtime.usdcAddress,
        b20Address: runtime.b20Address,
        builderCode: runtime.agent.builderCode,
        health: {
          operatingReserve: health.operatingReserve,
          operatingReserveFloor: health.operatingReserveFloor,
          investableSurplus: health.investableSurplus,
          b20RawBalance: health.b20RawBalance,
          b20UiShares: health.b20UiShares,
          collateralValueUsdc: health.collateralValueUsdc,
          debtUsdc: health.debtUsdc,
          currentLtvBps: health.currentLtvBps,
          maxLtvBps: health.maxLtvBps,
          referencePriceUsdc: health.referencePriceUsdc,
          priceStale: health.priceStale,
          creditFrozen: health.creditFrozen,
        },
        recentEvents: {
          revenueRoutedCount: revenueLogs.length,
          overflowInvestedCount: investLogs.length,
          latestTxHashes: [...revenueLogs, ...investLogs]
            .slice(-10)
            .reverse()
            .map((l) => l.transactionHash),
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
        detail: err instanceof Error ? err.message : String(err),
        complianceNotice: NON_US_DISCLOSURE,
      },
      { status: 503 },
    );
  } finally {
    metric("treasury.health.read", 1, { outcome });
    metric("treasury.health.duration_ms", performance.now() - startedAt, { outcome });
  }
}
