import { metric } from "@vercel/functions";
import { createPublicClient, http, parseAbiItem } from "viem";
import { baseSepolia } from "viem/chains";
import { serializeHealth, serializePortfolio } from "../src/agent/controller.js";
import { NON_US_DISCLOSURE } from "../src/compliance/gate.js";
import { maybeAutoHealSepoliaOracles } from "../src/server/oracleKeeper.js";
import { loadSpillwayRuntime } from "../src/server/runtime.js";
import { sanitizePublicError } from "../src/server/sanitizeError.js";

const SEPOLIA_LOGS_FALLBACK_RPC = "https://base-sepolia-rpc.publicnode.com";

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
    await maybeAutoHealSepoliaOracles(runtime);
    const [health, portfolio] = await Promise.all([
      runtime.agent.readHealth(),
      runtime.agent.readPortfolio(),
    ]);

    let revenueRoutedCount = 0;
    let overflowInvestedCount = 0;
    let latestTxHashes: (`0x${string}` | null)[] = [];

    try {
      const logClient =
        runtime.chainId === 84532 && runtime.rpcUrl.includes("sepolia.base.org")
          ? createPublicClient({
              chain: baseSepolia,
              transport: http(SEPOLIA_LOGS_FALLBACK_RPC, { timeout: 10_000 }),
            })
          : runtime.publicClient;

      const latestBlock = await logClient.getBlockNumber();
      const fromBlock = latestBlock > 45_000n ? latestBlock - 45_000n : 0n;
      const [allRevenueLogs, allInvestLogs] = await Promise.all([
        logClient.getLogs({
          address: runtime.treasuryAddress,
          event: REVENUE_ROUTED_EVENT,
          fromBlock,
          toBlock: latestBlock,
        }),
        logClient.getLogs({
          address: runtime.treasuryAddress,
          event: OVERFLOW_INVESTED_EVENT,
          fromBlock,
          toBlock: latestBlock,
        }),
      ]);

      revenueRoutedCount = allRevenueLogs.length;
      overflowInvestedCount = allInvestLogs.length;
      latestTxHashes = [...allRevenueLogs, ...allInvestLogs]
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
