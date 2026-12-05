import assert from "node:assert/strict";
import { describe, it } from "node:test";
import hre from "hardhat";
import { parseUnits, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  checkDemoRateLimit,
  checkFaucetRateLimit,
  checkOracleSimulationRateLimit,
  executeDemoAction,
  resetDemoRateLimitForTest,
} from "../api/demo/action.js";
import { GET as healthGet } from "../api/health.js";
import { extractTickerFromRequest } from "../api/intel/[ticker].js";
import { buildErc8021Suffix } from "../src/agent/builderCode.js";
import { SpillwayAgentController } from "../src/agent/controller.js";
import { toPublicTelemetrySummary, type B20TelemetryRecord } from "../src/b20/telemetry.js";
import type { SpillwayRuntime } from "../src/server/runtime.js";
import { sanitizePublicError } from "../src/server/sanitizeError.js";

const POLICY_ID = 1n;
const RESERVE_FLOOR = parseUnits("50", 6);
const BASE_NAV_8 = parseUnits("120", 8);

function makeMockTelemetry(ticker: string, b20Addr: Address): B20TelemetryRecord {
  return {
    ticker,
    company: "NVIDIA",
    address: b20Addr,
    navFeed: "0x04689a41629776563E6822F76f2e57D148d28513",
    onchainSymbol: ticker,
    decimals: 8,
    rawSupply: "100000000000",
    rawShares: "1000.0000",
    uiSupply: "100000000000",
    uiShares: "1000.0000",
    multiplierWad: "1000000000000000000",
    multiplierFormatted: "1.00000000",
    corporateActionDetected: false,
    driftBps: "0.00",
    pausedFeatures: [],
    isTransfersPaused: false,
    tokenNavUsd: "120.0000",
    impliedSharePriceUsd: "120.0000",
    impliedSharePriceUsdc6: "120000000",
    marketCapUsd: "120000.00",
    navUpdatedAt: new Date().toISOString(),
    navAgeSeconds: 60,
    navStatus: "LIVE",
    fetchedAt: new Date().toISOString(),
  };
}

async function createMockRuntime(): Promise<SpillwayRuntime> {
  const { viem } = await hre.network.create();
  const [ownerWallet, agentWallet, deskWallet] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();

  const payerAccount = privateKeyToAccount(generatePrivateKey());
  const usdc = await viem.deployContract("MockUSDC");
  const registry = await viem.deployContract("PolicyRegistryMock");
  await registry.write.createPolicy([POLICY_ID]);

  const b20 = await viem.deployContract("B20SpecToken", [
    "NVIDIA Tokenized Stock",
    "NVDAc",
    registry.address,
    POLICY_ID,
  ]);
  const nvdaFeed = await viem.deployContract("ChainlinkNavFeedMock", [
    "Coinbase NVDA / USD NAV",
    BASE_NAV_8,
    ownerWallet.account.address,
  ]);
  const venue = await viem.deployContract("RfqLiquidityVenue", [usdc.address, 15n, 86_400n]);
  await venue.write.setAssetOracle([b20.address, nvdaFeed.address]);

  const treasury = await viem.deployContract("SpillwayTreasury", [
    usdc.address,
    b20.address,
    nvdaFeed.address,
    venue.address,
    registry.address,
    POLICY_ID,
    agentWallet.account.address,
    deskWallet.account.address,
    RESERVE_FLOOR,
    3000n,
    5000n,
    86_400n,
    100n,
  ]);

  await usdc.write.mint([payerAccount.address, parseUnits("10000", 6)]);
  await usdc.write.mint([deskWallet.account.address, parseUnits("10000", 6)]);
  await usdc.write.mint([venue.address, parseUnits("100000", 6)]);
  await b20.write.mint([venue.address, parseUnits("1000", 8)]);
  await usdc.write.approve([treasury.address, parseUnits("10000", 6)], {
    account: deskWallet.account,
  });

  const builderCode = "bc_spillway_api";
  const agent = new SpillwayAgentController({
    publicClient,
    agentWallet,
    treasuryAddress: treasury.address,
    usdcAddress: usdc.address,
    b20Address: b20.address,
    builderCode,
    dataSuffix: buildErc8021Suffix(builderCode),
    fetchUniverseTelemetry: async () => [makeMockTelemetry("NVDAc", b20.address)],
  });

  return {
    chainId: await publicClient.getChainId(),
    rpcUrl: "http://127.0.0.1:8545",
    treasuryAddress: treasury.address,
    usdcAddress: usdc.address,
    b20Address: b20.address,
    navOracleAddress: nvdaFeed.address,
    venueAddress: venue.address,
    intelPriceUsdcAtomic: parseUnits("25", 6).toString(),
    publicClient,
    agent,
    facilitatorWallet: deskWallet,
    ownerWallet,
    demoPayerAccount: payerAccount,
    demoVendorAddress: "0x000000000000000000000000000000000000dEaD" as Address,
    intelContext: {
      chainId: await publicClient.getChainId(),
      usdcAddress: usdc.address,
      treasuryAddress: treasury.address,
      priceUsdcAtomic: parseUnits("25", 6).toString(),
      publicClient,
      facilitatorWallet: deskWallet,
      agent,
      fetchUniverse: async () => [makeMockTelemetry("NVDAc", b20.address)],
    },
  };
}

describe("Vercel API Routes & Demo Actions — No BigInt Crash, Tier Separation & Rate Limit", () => {
  it("health route, Vercel rewrite ticker extraction, public summary stripping, and rate limit 429", async () => {
    const res = await healthGet();
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.service, "spillway");

    assert.equal(
      extractTickerFromRequest(new Request("https://app.vercel.app/api/intel/[ticker]?ticker=SNDKc")),
      "SNDKc",
    );
    assert.equal(
      extractTickerFromRequest(new Request("https://app.vercel.app/api/intel/%5Bticker%5D")),
      "NVDAc",
    );

    // Public telemetry summary MUST strip atomic execution fields (reserved for paid x402 tier)
    const full = makeMockTelemetry("NVDAc", "0x0000000000000000000000000000000000000001" as Address);
    const pub = toPublicTelemetrySummary(full) as unknown as Record<string, unknown>;
    assert.equal(pub.ticker, "NVDAc");
    assert.equal(pub.multiplierWad, undefined);
    assert.equal(pub.navFeed, undefined);
    assert.equal(pub.rawSupply, undefined);

    // Sliding-window rate limiter enforces HTTP 429 with Retry-After
    resetDemoRateLimitForTest();
    const t0 = 1_700_000_000_000;
    for (let i = 0; i < 3; i++) {
      const ok = checkDemoRateLimit(
        new Request("https://app.vercel.app/api/demo/action", {
          headers: { "x-forwarded-for": "203.0.113.10" },
        }),
        t0 + i * 1000,
        3,
      );
      assert.equal(ok, null);
    }
    const limited = checkDemoRateLimit(
      new Request("https://app.vercel.app/api/demo/action", {
        headers: { "x-forwarded-for": "203.0.113.10" },
      }),
      t0 + 4000,
      3,
    );
    assert.ok(limited);
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get("Retry-After"));

    // Stricter oracle simulation cooldown (2 per 5m)
    for (let i = 0; i < 2; i++) {
      assert.equal(
        checkOracleSimulationRateLimit(
          new Request("https://app.vercel.app/api/demo/action", {
            headers: { "x-real-ip": "203.0.113.11" },
          }),
          t0 + i * 1000,
        ),
        null,
      );
    }
    const oracleLimited = checkOracleSimulationRateLimit(
      new Request("https://app.vercel.app/api/demo/action", {
        headers: { "x-real-ip": "203.0.113.11" },
      }),
      t0 + 5000,
    );
    assert.ok(oracleLimited);
    assert.equal(oracleLimited.status, 429);

    // Public error sanitizer strips RPC URLs and secret query params
    const redacted = sanitizePublicError(
      new Error("HTTP request failed. URL: https://base-sepolia.g.alchemy.com/v2/secret123?api_key=abc"),
    );
    assert.equal(redacted.includes("alchemy.com"), false);
    assert.equal(redacted.includes("secret123"), false);
    assert.equal(redacted.includes("[redacted-url]"), true);
    resetDemoRateLimitForTest();
  });

  it("executeDemoAction handles malformed JSON (400), DEMO_ACTION_TOKEN (401), and draw_working_capital headroom/409", async () => {
    const runtime = await createMockRuntime();
    const deps = { getBaseOracleAnswer8: async () => BASE_NAV_8 };

    const badJson = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: "{bad",
      }),
      runtime,
      deps,
    );
    assert.equal(badJson.status, 400);

    process.env.DEMO_ACTION_TOKEN = "secret-demo-token";
    try {
      const unauth = await executeDemoAction(
        new Request("https://app.vercel.app/api/demo/action", {
          method: "POST",
          body: JSON.stringify({ action: "simulate_illegal_reserve_spend" }),
        }),
        runtime,
        deps,
      );
      assert.equal(unauth.status, 401);
    } finally {
      delete process.env.DEMO_ACTION_TOKEN;
    }

    const noCollateral = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "draw_working_capital" }),
      }),
      runtime,
      deps,
    );
    assert.equal(noCollateral.status, 409);

    for (let i = 0; i < 3; i++) {
      await executeDemoAction(
        new Request("https://app.vercel.app/api/demo/action", {
          method: "POST",
          body: JSON.stringify({ action: "buy_intel_x402", ticker: "NVDAc" }),
        }),
        runtime,
        deps,
      );
    }
    await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "spend_operating_cost", amountUsdc: "10" }),
      }),
      runtime,
      deps,
    );
    const clampedDraw = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "draw_working_capital" }),
      }),
      runtime,
      deps,
    );
    assert.equal(clampedDraw.status, 200);
    const clampedBody = await clampedDraw.json();
    assert.ok(Number(clampedBody.health.debtUsdc) > 0);
    assert.ok(clampedBody.health.currentLtvBps < 3000);
  });

  it("executeDemoAction serializes all actions without BigInt errors, enforces bounds, and is idempotent on Chainlink crash/restore", async () => {
    const runtime = await createMockRuntime();
    const deps = { getBaseOracleAnswer8: async () => BASE_NAV_8 };

    // Testnet runtime (not chain 8453) allows US judges; Base Mainnet runtime (chain 8453) blocks US with 451
    const usMainnetRes = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        headers: { "x-vercel-ip-country": "US" },
        body: JSON.stringify({ action: "buy_intel_x402" }),
      }),
      { ...runtime, chainId: 8453 },
      deps,
    );
    assert.equal(usMainnetRes.status, 451);

    const buy1 = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "buy_intel_x402", ticker: "NVDAc" }),
      }),
      runtime,
      deps,
    );
    assert.equal(buy1.status, 200);

    const badSpend = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "spend_operating_cost", amountUsdc: "1000" }),
      }),
      runtime,
      deps,
    );
    assert.equal(badSpend.status, 400);

    const negRes = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "simulate_illegal_reserve_spend", amountUsdc: "10" }),
      }),
      runtime,
      deps,
    );
    assert.equal(negRes.status, 200);
    assert.equal((await negRes.json()).proof.errorName, "ReserveFloorProtected");

    const crash1 = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "crash_collateral_price" }),
      }),
      runtime,
      deps,
    );
    assert.equal(crash1.status, 200);
    const crash1Body = await crash1.json();
    assert.equal(crash1Body.health.referencePriceUsdc, "72");

    // Repeating crash is idempotent ($72, not $43.2)
    const crash2 = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "crash_collateral_price" }),
      }),
      runtime,
      deps,
    );
    assert.equal((await crash2.json()).health.referencePriceUsdc, "72");

    const restore = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "reset_demo_state" }),
      }),
      runtime,
      deps,
    );
    assert.equal(restore.status, 200);
    assert.equal((await restore.json()).health.referencePriceUsdc, "120");

    // Live server-side LLM clamp proof: unregistered hallucinated ticker MUST be clamped to healthy NVDAc
    const llmClampRes = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "simulate_llm_clamp" }),
      }),
      runtime,
      deps,
    );
    assert.equal(llmClampRes.status, 200);
    const llmClampBody = await llmClampRes.json();
    assert.equal(llmClampBody.decision.mode, "llm-clamped-v2");
    assert.equal(llmClampBody.decision.llmClamped, true);
    assert.equal(llmClampBody.decision.selectedTicker, "NVDAc");

    // Gasless testnet MockUSDC faucet: invalid address -> 400, valid address -> 200 (10 USDC minted)
    const badFaucet = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "claim_testnet_faucet", recipient: "not-an-address" }),
      }),
      runtime,
      deps,
    );
    assert.equal(badFaucet.status, 400);

    const judgeAddr = privateKeyToAccount(generatePrivateKey()).address;
    const okFaucet = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "claim_testnet_faucet", recipient: judgeAddr }),
      }),
      runtime,
      deps,
    );
    assert.equal(okFaucet.status, 200);
    const faucetBody = await okFaucet.json();
    assert.equal(faucetBody.amountUsdc, "10");
    assert.equal(faucetBody.newBalanceUsdc, "10");
    assert.ok(faucetBody.txHash);

    // Faucet rate limit: 2 claims/hour allowed, 3rd returns 429
    resetDemoRateLimitForTest();
    const fNow = 1_700_000_000_000;
    for (let i = 0; i < 2; i++) {
      assert.equal(
        checkFaucetRateLimit(
          new Request("https://app.vercel.app/api/demo/action", {
            headers: { "x-real-ip": "203.0.113.55" },
          }),
          judgeAddr,
          fNow + i * 1000,
        ),
        null,
      );
    }
    const faucetLimited = checkFaucetRateLimit(
      new Request("https://app.vercel.app/api/demo/action", {
        headers: { "x-real-ip": "203.0.113.55" },
      }),
      judgeAddr,
      fNow + 3000,
    );
    assert.ok(faucetLimited);
    assert.equal(faucetLimited.status, 429);
    resetDemoRateLimitForTest();
  });
});
