import assert from "node:assert/strict";
import { describe, it } from "node:test";
import hre from "hardhat";
import { parseUnits, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { executeDemoAction } from "../api/demo/action.js";
import { GET as healthGet } from "../api/health.js";
import { extractTickerFromRequest } from "../api/intel/[ticker].js";
import { buildErc8021Suffix } from "../src/agent/builderCode.js";
import { SpillwayAgentController } from "../src/agent/controller.js";
import type { SpillwayRuntime } from "../src/server/runtime.js";

const POLICY_ID = 1n;
const RESERVE_FLOOR = parseUnits("50", 6);
const BASE_PRICE = parseUnits("120", 6);

async function createMockRuntime(): Promise<SpillwayRuntime> {
  const { viem } = await hre.network.connect();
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
  const treasury = await viem.deployContract("SpillwayTreasury", [
    usdc.address,
    b20.address,
    registry.address,
    POLICY_ID,
    agentWallet.account.address,
    deskWallet.account.address,
    RESERVE_FLOOR,
    3000n,
    5000n,
    BASE_PRICE,
  ]);

  await usdc.write.mint([payerAccount.address, parseUnits("10000", 6)]);
  await usdc.write.mint([deskWallet.account.address, parseUnits("10000", 6)]);
  await b20.write.mint([deskWallet.account.address, parseUnits("1000", 8)]);
  await usdc.write.approve([treasury.address, parseUnits("10000", 6)], {
    account: deskWallet.account,
  });
  await b20.write.approve([treasury.address, parseUnits("1000", 8)], {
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
  });

  return {
    chainId: await publicClient.getChainId(),
    rpcUrl: "http://127.0.0.1:8545",
    treasuryAddress: treasury.address,
    usdcAddress: usdc.address,
    b20Address: b20.address,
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
      fetchTelemetry: async (ticker) => ({
        ticker,
        company: "NVIDIA",
        address: b20.address,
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
        impliedSharePriceUsdc6: BASE_PRICE.toString(),
        marketCapUsd: "120000.00",
        navUpdatedAt: new Date().toISOString(),
        navAgeSeconds: 60,
        navStatus: "LIVE",
        fetchedAt: new Date().toISOString(),
      }),
    },
  };
}

describe("Vercel API Routes & Demo Actions — No BigInt Crash & Bounds Check", () => {
  it("health route returns 200 JSON and extractTickerFromRequest handles Vercel rewrites", async () => {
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
    assert.equal(
      extractTickerFromRequest(new Request("https://app.vercel.app/api/intel/TSLAc")),
      "TSLAc",
    );
    assert.equal(
      extractTickerFromRequest(new Request("https://app.vercel.app/api/intel/")),
      "NVDAc",
    );
  });

  it("executeDemoAction handles malformed JSON (400), DEMO_ACTION_TOKEN (401), and draw_working_capital headroom/409", async () => {
    const runtime = await createMockRuntime();
    const deps = { getBaseReferencePriceUsdc6: async () => BASE_PRICE };

    // Malformed JSON -> 400
    const badJson = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: "{bad",
      }),
      runtime,
      deps,
    );
    assert.equal(badJson.status, 400);

    // Optional DEMO_ACTION_TOKEN -> 401 when missing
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

    // With 0 B20 collateral, draw_working_capital returns clean 409 (not 500!)
    const noCollateral = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "draw_working_capital" }),
      }),
      runtime,
      deps,
    );
    assert.equal(noCollateral.status, 409);

    // Deposit 50 + 25 = 75 -> 50 reserve + 25 overflow buys B20 ($24.99 collateral -> max ~7.49 borrow)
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
    // Spend 10 USDC operating cost (deficit = 10 > 7.49 headroom) -> ensureWorkingCapital clamps cleanly to headroom!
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

  it("executeDemoAction serializes all actions without BigInt errors, enforces bounds, and is idempotent on crash/restore", async () => {
    const runtime = await createMockRuntime();
    const deps = { getBaseReferencePriceUsdc6: async () => BASE_PRICE };

    // 1. US compliance block
    const usRes = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        headers: { "x-vercel-ip-country": "US" },
        body: JSON.stringify({ action: "buy_intel_x402" }),
      }),
      runtime,
      deps,
    );
    assert.equal(usRes.status, 451);

    // 2. Buy intel x402 (25 USDC -> reserve=25)
    const buy1 = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "buy_intel_x402", ticker: "NVDAc" }),
      }),
      runtime,
      deps,
    );
    assert.equal(buy1.status, 200);

    // 3. Reject out-of-bounds spend_operating_cost
    const badSpend = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "spend_operating_cost", amountUsdc: "1000" }),
      }),
      runtime,
      deps,
    );
    assert.equal(badSpend.status, 400);

    // 4. Valid spend_operating_cost -> NO BigInt JSON error!
    const spendRes = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "spend_operating_cost", amountUsdc: "5" }),
      }),
      runtime,
      deps,
    );
    assert.equal(spendRes.status, 200);
    const spendBody = await spendRes.json();
    assert.equal(spendBody.health.operatingReserve, "20");

    // 5. simulate_illegal_reserve_spend -> ReserveFloorProtected
    const negRes = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "simulate_illegal_reserve_spend", amountUsdc: "10" }),
      }),
      runtime,
      deps,
    );
    assert.equal(negRes.status, 200);
    const negBody = await negRes.json();
    assert.equal(negBody.proof.errorName, "ReserveFloorProtected");

    // 6. Idempotent crash_collateral_price (calling twice keeps 72 USDC, never compounds!)
    const crash1 = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "crash_collateral_price" }),
      }),
      runtime,
      deps,
    );
    assert.equal(crash1.status, 200);
    assert.equal((await crash1.json()).health.referencePriceUsdc, "72");

    const crash2 = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "crash_collateral_price" }),
      }),
      runtime,
      deps,
    );
    assert.equal(crash2.status, 200);
    assert.equal((await crash2.json()).health.referencePriceUsdc, "72");

    // 7. Idempotent restore_collateral_price -> back to 120 USDC
    const restore = await executeDemoAction(
      new Request("https://app.vercel.app/api/demo/action", {
        method: "POST",
        body: JSON.stringify({ action: "restore_collateral_price" }),
      }),
      runtime,
      deps,
    );
    assert.equal(restore.status, 200);
    assert.equal((await restore.json()).health.referencePriceUsdc, "120");
  });
});
