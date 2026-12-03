import assert from "node:assert/strict";
import { describe, it } from "node:test";
import hre from "hardhat";
import { keccak256, parseUnits, stringToHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { buildErc8021Suffix, extractErc8021Codes } from "../src/agent/builderCode.js";
import { SpillwayAgentController } from "../src/agent/controller.js";
import type { B20TelemetryRecord } from "../src/b20/telemetry.js";
import { enforceNonUsExecution } from "../src/compliance/gate.js";
import {
  handlePaidIntelRequest,
  payAndFetchIntel,
  type IntelServiceContext,
} from "../src/x402/intelService.js";

const POLICY_ID = 1n;
const RESERVE_FLOOR = parseUnits("100", 6); // 100 USDC
const INITIAL_PRICE = parseUnits("120", 6); // 120 USDC per 1.0 UI share
const MAX_LTV_BPS = 3000n;
const REPAYMENT_BPS = 5000n;

function mockNvdaTelemetry(): B20TelemetryRecord {
  return {
    ticker: "NVDAc",
    company: "NVIDIA",
    address: "0xb20000000000000000000078ee7ce2fE4908108C",
    navFeed: "0x04689a41629776563E6822F76f2e57D148d28513",
    onchainSymbol: "NVDAc",
    decimals: 8,
    rawSupply: "7411023382006",
    rawShares: "74110.2338",
    uiSupply: "7415010000000",
    uiShares: "74150.1000",
    multiplierWad: "1000537939576369481",
    multiplierFormatted: "1.00053794",
    corporateActionDetected: true,
    driftBps: "5.37",
    pausedFeatures: [],
    isTransfersPaused: false,
    tokenNavUsd: "152.2050",
    impliedSharePriceUsd: "152.1231",
    impliedSharePriceUsdc6: "152123100",
    marketCapUsd: "11279948.55",
    navUpdatedAt: new Date().toISOString(),
    navAgeSeconds: 120,
    navStatus: "LIVE",
    fetchedAt: new Date().toISOString(),
  };
}

async function deployX402Fixture(priceUsdcAtomic = "60000000") {
  const { viem } = await hre.network.connect();
  const [owner, agentWallet, deskWallet] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();

  const payerAccount = privateKeyToAccount(generatePrivateKey());
  const usdc = await viem.deployContract("MockUSDC");
  const registry = await viem.deployContract("PolicyRegistryMock");
  await registry.write.createPolicy([POLICY_ID]);

  const nvda = await viem.deployContract("B20SpecToken", [
    "NVIDIA Tokenized Stock",
    "NVDAc",
    registry.address,
    POLICY_ID,
  ]);
  const treasury = await viem.deployContract("SpillwayTreasury", [
    usdc.address,
    nvda.address,
    registry.address,
    POLICY_ID,
    agentWallet.account.address,
    deskWallet.account.address,
    RESERVE_FLOOR,
    MAX_LTV_BPS,
    REPAYMENT_BPS,
    INITIAL_PRICE,
  ]);

  await usdc.write.mint([payerAccount.address, parseUnits("10000", 6)]);
  await usdc.write.mint([deskWallet.account.address, parseUnits("10000", 6)]);
  await nvda.write.mint([deskWallet.account.address, parseUnits("1000", 8)]);
  await usdc.write.approve([treasury.address, parseUnits("10000", 6)], {
    account: deskWallet.account,
  });
  await nvda.write.approve([treasury.address, parseUnits("1000", 8)], {
    account: deskWallet.account,
  });

  const builderCode = "bc_spillway_test";
  const agent = new SpillwayAgentController({
    publicClient,
    agentWallet,
    treasuryAddress: treasury.address,
    usdcAddress: usdc.address,
    b20Address: nvda.address,
    builderCode,
    dataSuffix: buildErc8021Suffix(builderCode),
  });

  const ctx: IntelServiceContext = {
    chainId: await publicClient.getChainId(),
    usdcAddress: usdc.address,
    treasuryAddress: treasury.address,
    priceUsdcAtomic,
    publicClient,
    facilitatorWallet: deskWallet,
    agent,
    fetchTelemetry: async () => mockNvdaTelemetry(),
  };

  return { publicClient, owner, deskWallet, payerAccount, usdc, nvda, treasury, agent, ctx };
}

describe("x402 EIP-3009 + Autonomous Agent Loop (Red-to-Green E2E)", () => {
  it("NEGATIVE: unpaid and tampered x402 requests return 402 and leave treasury at 0", async () => {
    const { usdc, treasury, ctx } = await deployX402Fixture();

    const unpaidRes = await handlePaidIntelRequest(
      new Request("https://spillway.local/api/intel/NVDAc"),
      "NVDAc",
      ctx,
    );
    assert.equal(unpaidRes.status, 402);
    assert.ok(unpaidRes.headers.get("PAYMENT-REQUIRED"));

    const tamperedRes = await handlePaidIntelRequest(
      new Request("https://spillway.local/api/intel/NVDAc", {
        headers: { "PAYMENT-SIGNATURE": Buffer.from("{bad json").toString("base64") },
      }),
      "NVDAc",
      ctx,
    );
    assert.equal(tamperedRes.status, 402);

    // Valid JSON with invalid x402 schema or v1 mismatch MUST return 402 (never 503)
    const malformedSchemaRes = await handlePaidIntelRequest(
      new Request("https://spillway.local/api/intel/NVDAc", {
        headers: { "PAYMENT-SIGNATURE": Buffer.from(JSON.stringify({ x402Version: 1 })).toString("base64") },
      }),
      "NVDAc",
      ctx,
    );
    assert.equal(malformedSchemaRes.status, 402);
    assert.equal(await usdc.read.balanceOf([treasury.address]), 0n);
  });

  it("NEGATIVE: pre-settlement telemetry outage returns 502 without charging USDC, and replay returns 402", async () => {
    const { publicClient, payerAccount, usdc, treasury, ctx } = await deployX402Fixture(
      parseUnits("25", 6).toString(),
    );

    // Capture a real signed PAYMENT-SIGNATURE header
    let capturedPaymentHeader = "";
    const failingCtx: IntelServiceContext = {
      ...ctx,
      fetchTelemetry: async () => {
        throw new Error("Simulated Base Mainnet RPC outage");
      },
    };

    const outageRes = await payAndFetchIntel({
      url: "https://spillway.local/api/intel/NVDAc",
      payerAccount,
      publicClient,
      fetchFn: (req) => {
        const sig = req.headers.get("PAYMENT-SIGNATURE");
        if (sig) capturedPaymentHeader = sig;
        return handlePaidIntelRequest(req, "NVDAc", failingCtx);
      },
    });
    assert.equal(outageRes.status, 502);
    assert.equal(await usdc.read.balanceOf([treasury.address]), 0n);

    // Now replay that exact valid signature against healthy ctx -> succeeds once (200)
    const firstValid = await handlePaidIntelRequest(
      new Request("https://spillway.local/api/intel/NVDAc", {
        headers: { "PAYMENT-SIGNATURE": capturedPaymentHeader },
      }),
      "NVDAc",
      ctx,
    );
    assert.equal(firstValid.status, 200);
    assert.equal(await usdc.read.balanceOf([treasury.address]), parseUnits("25", 6));

    // Replaying the same signature a second time MUST fail with 402 and 0 extra USDC
    const replayRes = await handlePaidIntelRequest(
      new Request("https://spillway.local/api/intel/NVDAc", {
        headers: { "PAYMENT-SIGNATURE": capturedPaymentHeader },
      }),
      "NVDAc",
      ctx,
    );
    assert.equal(replayRes.status, 402);
    assert.equal(await usdc.read.balanceOf([treasury.address]), parseUnits("25", 6));
  });

  it("NEGATIVE COMPLIANCE: enforceNonUsExecution blocks US requests with HTTP 451", async () => {
    const blocked = enforceNonUsExecution(
      new Request("https://spillway.local/api/intel/NVDAc", {
        headers: { "x-vercel-ip-country": "US" },
      }),
    );
    assert.ok(blocked);
    assert.equal(blocked.status, 451);

    const allowed = enforceNonUsExecution(
      new Request("https://spillway.local/api/intel/NVDAc", {
        headers: { "x-vercel-ip-country": "SG" },
      }),
    );
    assert.equal(allowed, null);
  });

  it("POSITIVE 2.1: x402 payment fills reserve first with ERC-8021 attribution, proves ReserveFloorProtected, then invests overflow", async () => {
    const { publicClient, payerAccount, agent, ctx } = await deployX402Fixture(
      parseUnits("60", 6).toString(),
    );

    // First 60 USDC x402 payment (below 100 USDC floor)
    const first = await payAndFetchIntel({
      url: "https://spillway.local/api/intel/NVDAc",
      payerAccount,
      publicClient,
      fetchFn: (req) => handlePaidIntelRequest(req, "NVDAc", ctx),
    });
    assert.equal(first.status, 200);
    assert.equal(first.body.agentCycle.afterHealth.operatingReserve, "60");
    assert.equal(first.body.agentCycle.afterHealth.b20UiShares, "0");

    // Verify exact ERC-8021 Builder Code decoded from onchain calldata
    const syncAction = first.body.agentCycle.actions[0];
    assert.equal(syncAction.action, "sync_revenue");
    const tx = await publicClient.getTransaction({ hash: syncAction.txHash });
    assert.deepEqual(extractErc8021Codes(tx.input), ["bc_spillway_test"]);

    // Negative Proof: agent attempting to invest operating reserve reverts ReserveFloorProtected
    const negProof = await agent.simulateIllegalReserveSpend(parseUnits("10", 6));
    assert.equal(negProof.reverted, true);
    assert.equal(negProof.errorName, "ReserveFloorProtected");

    // Second 160 USDC x402 payment (total 220 -> 100 reserve + 120 overflow buys 1.00000000 NVDAc)
    ctx.priceUsdcAtomic = parseUnits("160", 6).toString();
    const second = await payAndFetchIntel({
      url: "https://spillway.local/api/intel/NVDAc",
      payerAccount,
      publicClient,
      fetchFn: (req) => handlePaidIntelRequest(req, "NVDAc", ctx),
    });
    assert.equal(second.status, 200);
    assert.equal(second.body.agentCycle.afterHealth.operatingReserve, "100");
    assert.equal(second.body.agentCycle.afterHealth.investableSurplus, "0");
    assert.equal(second.body.agentCycle.afterHealth.b20UiShares, "1");
    assert.ok(
      second.body.agentCycle.actions.some(
        (a: { action: string }) => a.action === "invest_overflow_b20",
      ),
    );
  });

  it("POSITIVE + STRESS 2.3: draws working capital, freezes on -40% crash, and autonomously deleverages on next x402 revenue", async () => {
    const { publicClient, payerAccount, treasury, agent, ctx } = await deployX402Fixture(
      parseUnits("1300", 6).toString(),
    );

    // Build $1,200 B20 collateral + $100 reserve via x402
    const seed = await payAndFetchIntel({
      url: "https://spillway.local/api/intel/NVDAc",
      payerAccount,
      publicClient,
      fetchFn: (req) => handlePaidIntelRequest(req, "NVDAc", ctx),
    });
    assert.equal(seed.status, 200);
    assert.equal(seed.body.agentCycle.afterHealth.collateralValueUsdc, "1200");

    // Spend $50 operating cost, then draw working capital back to $100 floor
    await agent.spendOperatingCost(
      "0x000000000000000000000000000000000000dEaD",
      parseUnits("50", 6),
      "compute-bill",
    );
    const drawAction = await agent.ensureWorkingCapital(RESERVE_FLOOR, "working-cap-draw");
    assert.ok(drawAction);
    assert.equal((await agent.readHealth()).debtUsdcRaw, parseUnits("50", 6));

    // Draw another 250 USDC via direct controller/treasury? Let's draw up to 300 USDC total debt (25% LTV)
    await agent.ensureWorkingCapital(parseUnits("350", 6), "working-cap-topup");
    assert.equal((await agent.readHealth()).debtUsdcRaw, parseUnits("300", 6));

    // Simulate -40% collateral crash ($120 -> $72/share -> LTV = 41.67% >= 30% -> creditFrozen)
    await treasury.write.setReferencePrice([parseUnits("72", 6)]);
    assert.equal((await agent.readHealth()).creditFrozen, true);

    // Next 10 USDC x402 purchase triggers autonomous debt repayment & collateral deleverage
    ctx.priceUsdcAtomic = parseUnits("10", 6).toString();
    const recovery = await payAndFetchIntel({
      url: "https://spillway.local/api/intel/NVDAc",
      payerAccount,
      publicClient,
      fetchFn: (req) => handlePaidIntelRequest(req, "NVDAc", ctx),
    });
    assert.equal(recovery.status, 200);
    assert.equal(recovery.body.agentCycle.afterHealth.creditFrozen, false);
    assert.ok(
      recovery.body.agentCycle.afterHealth.currentLtvBps < 3000,
      `Expected LTV < 3000 bps after autonomous deleverage, got ${recovery.body.agentCycle.afterHealth.currentLtvBps}`,
    );
    assert.ok(
      recovery.body.agentCycle.actions.some(
        (a: { action: string }) => a.action === "deleverage_collateral",
      ),
    );
  });
});
