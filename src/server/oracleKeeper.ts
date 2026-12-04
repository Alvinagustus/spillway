import { parseAbi, parseUnits } from "viem";
import { fetchAllB20Telemetry } from "../b20/telemetry.js";
import type { SpillwayRuntime } from "./runtime.js";
import { sanitizePublicError } from "./sanitizeError.js";

const CHAINLINK_MOCK_ABI = parseAbi(["function updateAnswer(int256 newAnswer) external"]);
const MOCK_USDC_BALANCE_ABI = parseAbi([
  "function balanceOf(address account) external view returns (uint256)",
  "function mint(address to, uint256 amount) external",
]);

const CHECK_THROTTLE_MS = 45_000;
const CRASH_AUTO_RESTORE_SECONDS = 300; // 5 minutes: lets active judges inspect -40% crash, auto-heals abandoned state
const SEPOLIA_REFRESH_SECONDS = 43_200; // 12 hours: refreshes Sepolia mirror well before 24h maxOracleDelay

const lastCheckByTreasury = new Map<string, number>();

/**
 * Self-healing keeper for Base Sepolia demo mirrors:
 * 1. Auto-restores abandoned -40% simulated crashes after 5 minutes so the next judge never lands on a broken vault.
 * 2. Refreshes Sepolia ChainlinkNavFeedMock mirrors after 12 hours whenever Base Mainnet NAV is within its 24h window.
 * 3. Tops up the gasless demoPayer MockUSDC balance if it ever dips below 100 USDC.
 */
export async function maybeAutoHealSepoliaOracles(runtime: SpillwayRuntime): Promise<boolean> {
  if (!runtime.ownerWallet?.account || runtime.chainId !== 84532) {
    return false;
  }

  const key = runtime.treasuryAddress.toLowerCase();
  const nowMs = Date.now();
  const prevMs = lastCheckByTreasury.get(key) ?? 0;
  if (nowMs - prevMs < CHECK_THROTTLE_MS) {
    return false;
  }
  lastCheckByTreasury.set(key, nowMs);

  try {
    const portfolio = await runtime.agent.readPortfolio();
    if (portfolio.length === 0) return false;

    const nowSec = Math.floor(nowMs / 1000);
    const anyNeedsInspection = portfolio.some(
      (pos) => pos.oracleStale || nowSec - pos.oracleUpdatedAt > CRASH_AUTO_RESTORE_SECONDS,
    );

    let healed = false;
    if (anyNeedsInspection) {
      const universe = await fetchAllB20Telemetry();
      const byTicker = new Map(universe.map((u) => [u.ticker.toUpperCase(), u]));

      for (const pos of portfolio) {
        const live = byTicker.get(pos.symbol.toUpperCase());
        if (!live) continue;

        const ageSec = Math.max(0, nowSec - pos.oracleUpdatedAt);
        const mainImplied = BigInt(live.impliedSharePriceUsdc6 || "0");
        const isAbandonedCrash =
          ageSec > CRASH_AUTO_RESTORE_SECONDS &&
          mainImplied > 0n &&
          pos.impliedSharePriceUsdcRaw * 100n < mainImplied * 80n;
        const isAgingMirror =
          (pos.oracleStale || ageSec > SEPOLIA_REFRESH_SECONDS) && live.navAgeSeconds <= 86_400;

        if (!isAbandonedCrash && !isAgingMirror) continue;

        const targetAnswer8 = parseUnits(live.tokenNavUsd, 8);
        if (targetAnswer8 <= 0n) continue;

        const txHash = await runtime.ownerWallet.writeContract({
          account: runtime.ownerWallet.account,
          chain: runtime.ownerWallet.chain,
          address: pos.oracle,
          abi: CHAINLINK_MOCK_ABI,
          functionName: "updateAnswer",
          args: [targetAnswer8],
        });
        await runtime.publicClient.waitForTransactionReceipt({ hash: txHash });
        healed = true;
      }
    }

    if (runtime.demoPayerAccount) {
      const payerBal = await runtime.publicClient.readContract({
        address: runtime.usdcAddress,
        abi: MOCK_USDC_BALANCE_ABI,
        functionName: "balanceOf",
        args: [runtime.demoPayerAccount.address],
      });
      if (payerBal < parseUnits("100", 6)) {
        const mintHash = await runtime.ownerWallet.writeContract({
          account: runtime.ownerWallet.account,
          chain: runtime.ownerWallet.chain,
          address: runtime.usdcAddress,
          abi: MOCK_USDC_BALANCE_ABI,
          functionName: "mint",
          args: [runtime.demoPayerAccount.address, parseUnits("100000", 6)],
        });
        await runtime.publicClient.waitForTransactionReceipt({ hash: mintHash });
      }
    }

    return healed;
  } catch (err) {
    console.warn("Auto-heal oracle check skipped:", sanitizePublicError(err));
    return false;
  }
}
