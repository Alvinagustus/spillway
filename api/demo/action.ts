import { metric } from "@vercel/functions";
import { formatUnits, isAddress, parseAbi, parseUnits, zeroAddress, type Address } from "viem";
import { serializeHealth } from "../../src/agent/controller.js";
import {
  decideOverflowStrategy,
  serializeStrategyDecision,
} from "../../src/agent/strategist.js";
import { fetchAllB20Telemetry, fetchTickerTelemetry } from "../../src/b20/telemetry.js";
import { enforceNonUsExecution, NON_US_DISCLOSURE } from "../../src/compliance/gate.js";
import { maybeAutoHealSepoliaOracles } from "../../src/server/oracleKeeper.js";
import { loadSpillwayRuntime, type SpillwayRuntime } from "../../src/server/runtime.js";
import { sanitizePublicError } from "../../src/server/sanitizeError.js";
import { handlePaidIntelRequest, payAndFetchIntel } from "../../src/x402/intelService.js";

type DemoActionType =
  | "buy_intel_x402"
  | "spend_operating_cost"
  | "draw_working_capital"
  | "simulate_illegal_reserve_spend"
  | "simulate_llm_clamp"
  | "crash_collateral_price"
  | "restore_collateral_price"
  | "reset_demo_state"
  | "claim_testnet_faucet";

export interface DemoActionDeps {
  getBaseOracleAnswer8?: (symbol: string) => Promise<bigint>;
}

const CHAINLINK_MOCK_ABI = parseAbi([
  "function updateAnswer(int256 newAnswer) external",
  "function latestRoundData() external view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);
const MOCK_USDC_ABI = parseAbi([
  "function balanceOf(address account) external view returns (uint256)",
  "function mint(address to, uint256 amount) external",
]);

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 8;
const ORACLE_SIM_WINDOW_MS = 5 * 60_000;
const ORACLE_SIM_MAX_REQUESTS = 2;
const FAUCET_WINDOW_MS = 60 * 60_000;
const FAUCET_MAX_PER_HOUR = 2;
const ipHits = new Map<string, number[]>();
const oracleSimHits = new Map<string, number[]>();
const faucetIpHits = new Map<string, number[]>();
const faucetAddrHits = new Map<string, number[]>();

function resolveClientIp(request: Request): string {
  const vercelForwarded = request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
  const realIp = request.headers.get("x-real-ip")?.trim();
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return vercelForwarded || realIp || forwarded || "unknown";
}

function checkWindowLimit(
  store: Map<string, number[]>,
  clientKey: string,
  windowMs: number,
  maxRequests: number,
  nowMs: number,
  message: string,
): Response | null {
  const cutoff = nowMs - windowMs;
  if (store.size > 200) {
    for (const [k, stamps] of store) {
      const kept = stamps.filter((ts) => ts > cutoff);
      if (kept.length === 0) store.delete(k);
      else store.set(k, kept);
    }
  }
  const recent = (store.get(clientKey) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((recent[0] + windowMs - nowMs) / 1000));
    store.set(clientKey, recent);
    return Response.json(
      {
        error: message,
        retryAfterSeconds: retryAfterSec,
        complianceNotice: NON_US_DISCLOSURE,
      },
      {
        status: 429,
        headers: {
          "Retry-After": String(retryAfterSec),
          "Cache-Control": "no-store",
        },
      },
    );
  }
  recent.push(nowMs);
  store.set(clientKey, recent);
  return null;
}

export function checkDemoRateLimit(
  request: Request,
  nowMs = Date.now(),
  maxRequests = RATE_LIMIT_MAX_REQUESTS,
): Response | null {
  return checkWindowLimit(
    ipHits,
    resolveClientIp(request),
    RATE_LIMIT_WINDOW_MS,
    maxRequests,
    nowMs,
    "Rate limit exceeded for demo actions",
  );
}

export function checkOracleSimulationRateLimit(
  request: Request,
  nowMs = Date.now(),
  maxRequests = ORACLE_SIM_MAX_REQUESTS,
): Response | null {
  return checkWindowLimit(
    oracleSimHits,
    resolveClientIp(request),
    ORACLE_SIM_WINDOW_MS,
    maxRequests,
    nowMs,
    "Rate limit exceeded for oracle crash/restore simulation",
  );
}

export function checkFaucetRateLimit(
  request: Request,
  recipient?: string,
  nowMs = Date.now(),
  maxRequests = FAUCET_MAX_PER_HOUR,
): Response | null {
  const ipBlocked = checkWindowLimit(
    faucetIpHits,
    resolveClientIp(request),
    FAUCET_WINDOW_MS,
    maxRequests,
    nowMs,
    "Faucet rate limit exceeded (max 2 claims per hour per IP)",
  );
  if (ipBlocked) return ipBlocked;
  if (recipient && isAddress(recipient)) {
    return checkWindowLimit(
      faucetAddrHits,
      recipient.toLowerCase(),
      FAUCET_WINDOW_MS,
      maxRequests,
      nowMs,
      "Faucet cooldown active for this wallet (max 2 claims per hour)",
    );
  }
  return null;
}

export function resetDemoRateLimitForTest(): void {
  ipHits.clear();
  oracleSimHits.clear();
  faucetIpHits.clear();
  faucetAddrHits.clear();
}

function parseBoundedDemoUsdc(raw: unknown, fallback: string): bigint | null {
  if (raw !== undefined && typeof raw !== "string" && typeof raw !== "number") {
    return null;
  }
  const input = (raw === undefined ? fallback : String(raw)).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(input)) return null;
  const num = Number(input);
  if (!Number.isFinite(num) || num < 0.05 || num > 25) return null;
  return parseUnits(input, 6);
}

async function readCurrentOracleAnswer8(
  runtime: SpillwayRuntime,
  oracleAddress: Address,
): Promise<bigint> {
  try {
    const [, answer] = await runtime.publicClient.readContract({
      address: oracleAddress,
      abi: CHAINLINK_MOCK_ABI,
      functionName: "latestRoundData",
    });
    return answer > 0n ? answer : 0n;
  } catch {
    return 0n;
  }
}

async function resolveBaseOracleAnswer8(
  runtime: SpillwayRuntime,
  symbol: string,
  oracleAddress: Address,
  deps?: DemoActionDeps,
): Promise<bigint> {
  if (deps?.getBaseOracleAnswer8) {
    return deps.getBaseOracleAnswer8(symbol);
  }
  try {
    const live = await fetchTickerTelemetry(symbol);
    const parsed = parseUnits(live.tokenNavUsd, 8);
    if (parsed > 0n) return parsed;
  } catch {
    // Fall back to existing raw onchain oracle answer (preserves split-adjusted raw NAV for SNDKc 8x)
  }
  const existingRaw = await readCurrentOracleAnswer8(runtime, oracleAddress);
  if (existingRaw > 0n) return existingRaw;
  if (symbol.toUpperCase() === "NVDAC") {
    const envPrice = process.env.BASE_REFERENCE_PRICE_USDC?.trim();
    if (envPrice && /^\d+$/.test(envPrice) && BigInt(envPrice) > 0n) {
      return BigInt(envPrice) * 100n;
    }
  }
  return parseUnits("150", 8);
}

export async function executeDemoAction(
  request: Request,
  runtime: SpillwayRuntime,
  deps?: DemoActionDeps,
): Promise<Response> {
  const blocked = enforceNonUsExecution(request, runtime.chainId);
  if (blocked) return blocked;

  const expectedToken = process.env.DEMO_ACTION_TOKEN?.trim();
  if (expectedToken) {
    const auth = request.headers.get("authorization") ?? "";
    if (auth !== `Bearer ${expectedToken}`) {
      return Response.json({ error: "Unauthorized demo action" }, { status: 401 });
    }
  }

  let body: {
    action?: DemoActionType;
    ticker?: string;
    amountUsdc?: string;
    recipient?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "Invalid JSON request body" }, { status: 400 });
  }
  if (!body || typeof body !== "object") {
    return Response.json({ error: "Request body must be a JSON object" }, { status: 400 });
  }
  const action = body.action;

  if (action === "buy_intel_x402") {
    if (!runtime.demoPayerAccount) {
      return Response.json(
        { error: "DEMO_PAYER_PRIVATE_KEY is not configured for 1-click buyer" },
        { status: 503 },
      );
    }
    await maybeAutoHealSepoliaOracles(runtime);
    if (body.ticker !== undefined && typeof body.ticker !== "string") {
      return Response.json({ error: "ticker must be a string" }, { status: 400 });
    }
    const ticker = body.ticker || "NVDAc";
    const intelUrl = new URL(`/api/intel/${encodeURIComponent(ticker)}`, request.url).toString();
    const result = await payAndFetchIntel({
      url: intelUrl,
      payerAccount: runtime.demoPayerAccount,
      publicClient: runtime.publicClient,
      fetchFn: (req) => handlePaidIntelRequest(req, ticker, runtime.intelContext),
    });
    return Response.json({ action, status: result.status, result: result.body });
  }

  if (action === "spend_operating_cost") {
    const amount = parseBoundedDemoUsdc(body.amountUsdc, "0.25");
    if (amount === null) {
      return Response.json(
        { error: "amountUsdc must be between 0.05 and 25 USDC" },
        { status: 400 },
      );
    }
    const record = await runtime.agent.spendOperatingCost(
      runtime.demoVendorAddress,
      amount,
      `demo:opex:${Date.now()}`,
    );
    return Response.json({
      action,
      record,
      health: serializeHealth(await runtime.agent.readHealth()),
      complianceNotice: NON_US_DISCLOSURE,
    });
  }

  if (action === "draw_working_capital") {
    const healthBefore = await runtime.agent.readHealth();
    const record = await runtime.agent.ensureWorkingCapital(
      healthBefore.operatingReserveFloorRaw,
      `demo:wc:${Date.now()}`,
    );
    if (!record) {
      return Response.json(
        {
          error:
            "Working capital unavailable: either operating reserve already meets floor or B20 collateral LTV headroom is exhausted.",
          health: serializeHealth(healthBefore),
          complianceNotice: NON_US_DISCLOSURE,
        },
        { status: 409 },
      );
    }
    return Response.json({
      action,
      record,
      health: serializeHealth(await runtime.agent.readHealth()),
      complianceNotice: NON_US_DISCLOSURE,
    });
  }

  if (action === "simulate_illegal_reserve_spend") {
    const amount = parseBoundedDemoUsdc(body.amountUsdc, "10");
    if (amount === null) {
      return Response.json(
        { error: "amountUsdc must be between 0.05 and 25 USDC" },
        { status: 400 },
      );
    }
    const health = await runtime.agent.readHealth();
    const targetAmount =
      amount > health.investableSurplusRaw ? amount : health.investableSurplusRaw + 1_000_000n;
    const proof = await runtime.agent.simulateIllegalReserveSpend(targetAmount);
    return Response.json({
      action,
      proof,
      complianceNotice: NON_US_DISCLOSURE,
    });
  }

  if (
    action === "crash_collateral_price" ||
    action === "restore_collateral_price" ||
    action === "reset_demo_state"
  ) {
    if (!runtime.ownerWallet?.account) {
      return Response.json({ error: "DEPLOYER_PRIVATE_KEY not configured" }, { status: 503 });
    }
    const portfolio = await runtime.agent.readPortfolio();
    if (portfolio.length === 0) {
      return Response.json({ error: "No registered B20 oracle found" }, { status: 503 });
    }

    const nowSec = Math.floor(Date.now() / 1000);
    let lastTxHash: `0x${string}` | null = null;
    for (const pos of portfolio) {
      const baseAnswer8 = await resolveBaseOracleAnswer8(
        runtime,
        pos.symbol,
        pos.oracle,
        deps,
      );
      // Idempotent target: never compounds on repeated clicks
      const nextAnswer8 =
        action === "crash_collateral_price" ? (baseAnswer8 * 60n) / 100n : baseAnswer8;

      // Skip redundant restore write if raw oracle answer was updated <60s ago and is already within 1% of base NAV
      if (action !== "crash_collateral_price" && !deps?.getBaseOracleAnswer8) {
        const ageSec = Math.max(0, nowSec - pos.oracleUpdatedAt);
        if (ageSec < 60) {
          const currentRaw8 = await readCurrentOracleAnswer8(runtime, pos.oracle);
          if (currentRaw8 > 0n) {
            const diff =
              currentRaw8 > baseAnswer8 ? currentRaw8 - baseAnswer8 : baseAnswer8 - currentRaw8;
            if (diff * 100n <= baseAnswer8) {
              continue;
            }
          }
        }
      }

      const txHash = await runtime.ownerWallet.writeContract({
        account: runtime.ownerWallet.account,
        chain: runtime.ownerWallet.chain,
        address: pos.oracle,
        abi: CHAINLINK_MOCK_ABI,
        functionName: "updateAnswer",
        args: [nextAnswer8],
      });
      const receipt = await runtime.publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== "success") {
        throw new Error(`ChainlinkNavFeedMock.updateAnswer reverted onchain (${txHash})`);
      }
      lastTxHash = txHash;
    }

    if (action !== "crash_collateral_price" && runtime.demoPayerAccount && !deps?.getBaseOracleAnswer8) {
      try {
        const payerBal = await runtime.publicClient.readContract({
          address: runtime.usdcAddress,
          abi: MOCK_USDC_ABI,
          functionName: "balanceOf",
          args: [runtime.demoPayerAccount.address],
        });
        if (payerBal < parseUnits("1000", 6)) {
          const mintHash = await runtime.ownerWallet.writeContract({
            account: runtime.ownerWallet.account,
            chain: runtime.ownerWallet.chain,
            address: runtime.usdcAddress,
            abi: MOCK_USDC_ABI,
            functionName: "mint",
            args: [runtime.demoPayerAccount.address, parseUnits("100000", 6)],
          });
          await runtime.publicClient.waitForTransactionReceipt({ hash: mintHash });
        }
      } catch {
        // Non-fatal in unit mock contexts
      }
    }

    return Response.json({
      action,
      txHash: lastTxHash,
      health: serializeHealth(await runtime.agent.readHealth()),
      complianceNotice: NON_US_DISCLOSURE,
    });
  }

  if (action === "simulate_llm_clamp") {
    const [health, portfolio, universe] = await Promise.all([
      runtime.agent.readHealth(),
      runtime.agent.readPortfolio(),
      runtime.intelContext.fetchUniverse
        ? runtime.intelContext.fetchUniverse()
        : fetchAllB20Telemetry(),
    ]);
    const proposal = {
      selectedTicker: "UNREGISTERED_MEME",
      allocationBps: 10_000,
      thesis: "Attempt 100% allocation into an unregistered ticker outside PolicyRegistry",
    };
    const simulatedSurplus =
      health.investableSurplusRaw > 0n ? health.investableSurplusRaw : parseUnits("100", 6);
    const decision = await decideOverflowStrategy({
      universe,
      registeredAssets: portfolio,
      investableSurplusRaw: simulatedSurplus,
      currentLtvBps: health.currentLtvBps,
      creditFrozen: health.creditFrozen,
      llmAdvisor: async () => proposal,
    });
    return Response.json({
      action,
      proposal,
      decision: serializeStrategyDecision(decision),
      complianceNotice: NON_US_DISCLOSURE,
    });
  }

  if (action === "claim_testnet_faucet") {
    if (!runtime.ownerWallet?.account) {
      return Response.json({ error: "DEPLOYER_PRIVATE_KEY not configured" }, { status: 503 });
    }
    const rawRecipient = typeof body.recipient === "string" ? body.recipient.trim() : "";
    if (!isAddress(rawRecipient) || rawRecipient.toLowerCase() === zeroAddress) {
      return Response.json(
        { error: "Enter a valid non-zero Base Sepolia 0x wallet address" },
        { status: 400 },
      );
    }
    const recipient = rawRecipient as Address;
    const faucetAmount = parseUnits("10", 6);
    const txHash = await runtime.ownerWallet.writeContract({
      account: runtime.ownerWallet.account,
      chain: runtime.ownerWallet.chain,
      address: runtime.usdcAddress,
      abi: MOCK_USDC_ABI,
      functionName: "mint",
      args: [recipient, faucetAmount],
    });
    const receipt = await runtime.publicClient.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== "success") {
      throw new Error(`MockUSDC faucet mint reverted onchain (${txHash})`);
    }
    const newBal = await runtime.publicClient.readContract({
      address: runtime.usdcAddress,
      abi: MOCK_USDC_ABI,
      functionName: "balanceOf",
      args: [recipient],
    });
    return Response.json({
      action,
      recipient,
      amountUsdc: "10",
      usdcAddress: runtime.usdcAddress,
      txHash,
      newBalanceUsdc: formatUnits(newBal, 6),
      complianceNotice: NON_US_DISCLOSURE,
    });
  }

  return Response.json({ error: `Unsupported demo action: ${String(action)}` }, { status: 400 });
}

export async function POST(request: Request) {
  const startedAt = performance.now();
  let outcome = "success";

  const chainId = Number(process.env.CHAIN_ID || "84532");
  const blocked = enforceNonUsExecution(request, chainId);
  if (blocked) {
    metric("demo.action", 1, { outcome: "blocked_jurisdiction" });
    return blocked;
  }

  const rateLimited = checkDemoRateLimit(request);
  if (rateLimited) {
    metric("demo.action", 1, { outcome: "rate_limited" });
    return rateLimited;
  }

  const expectedToken = process.env.DEMO_ACTION_TOKEN?.trim();
  if (expectedToken) {
    const auth = request.headers.get("authorization") ?? "";
    if (auth !== `Bearer ${expectedToken}`) {
      metric("demo.action", 1, { outcome: "unauthorized" });
      return Response.json({ error: "Unauthorized demo action" }, { status: 401 });
    }
  }

  try {
    const peek = (await request.clone().json().catch(() => null)) as {
      action?: string;
      recipient?: string;
    } | null;
    if (peek?.action === "crash_collateral_price") {
      const oracleLimited = checkOracleSimulationRateLimit(request);
      if (oracleLimited) {
        metric("demo.action", 1, { outcome: "oracle_rate_limited" });
        return oracleLimited;
      }
    }
    if (peek?.action === "claim_testnet_faucet") {
      const faucetLimited = checkFaucetRateLimit(request, peek.recipient);
      if (faucetLimited) {
        metric("demo.action", 1, { outcome: "faucet_rate_limited" });
        return faucetLimited;
      }
    }

    const runtime = await loadSpillwayRuntime();
    const res = await executeDemoAction(request, runtime);
    if (res.status >= 400) outcome = `http_${res.status}`;
    return res;
  } catch (err) {
    outcome = "error";
    console.error("Demo action failed:", err);
    return Response.json(
      {
        error: "Demo action failed",
        detail: sanitizePublicError(err),
      },
      { status: 500 },
    );
  } finally {
    metric("demo.action", 1, { outcome });
    metric("demo.action.duration_ms", performance.now() - startedAt, { outcome });
  }
}
