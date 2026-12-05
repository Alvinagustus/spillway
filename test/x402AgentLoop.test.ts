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
  verifyIntelAttestation,
  type IntelServiceContext,
} from "../src/x402/intelService.js";

const POLICY_ID = 1n;
const RESERVE_FLOOR = parseUnits("100", 6); // 100 USDC
const INITIAL_NAV_8 = parseUnits("120", 8); // $120 per raw NVDAc
const MAX_LTV_BPS = 3000n;
const REPAYMENT_BPS = 5000n;
const MAX_ORACLE_DELAY = 86_400n;
const MAX_SLIPPAGE_BPS = 100n;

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
    tokenNavUsd: "120.0000",
    impliedSharePriceUsd: "119.9355",
    impliedSharePriceUsdc6: "119935500",
    marketCapUsd: "8893228.05",
    navUpdatedAt: new Date().toISOString(),
    navAgeSeconds: 120,
    navStatus: "LIVE",
    fetchedAt: new Date().toISOString(),
  };
}

async function deployX402Fixture(priceUsdcAtomic = "60000000") {
  const { viem } = await hre.network.create();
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
  const nvdaFeed = await viem.deployContract("ChainlinkNavFeedMock", [
    "Coinbase NVDA / USD NAV",
    INITIAL_NAV_8,
    owner.account.address,
  ]);
  const venue = await viem.deployContract("RfqLiquidityVenue", [
    usdc.address,
    0n,
    MAX_ORACLE_DELAY,
  ]);
  await venue.write.setAssetOracle([nvda.address, nvdaFeed.address]);

  const treasury = await viem.deployContract("SpillwayTreasury", [
    usdc.address,
    nvda.address,
    nvdaFeed.address,
    venue.address,
    registry.address,
    POLICY_ID,
    agentWallet.account.address,
    deskWallet.account.address,
    RESERVE_FLOOR,
    MAX_LTV_BPS,
    REPAYMENT_BPS,
    MAX_ORACLE_DELAY,
    MAX_SLIPPAGE_BPS,
  ]);

  await usdc.write.mint([payerAccount.address, parseUnits("10000", 6)]);
  await usdc.write.mint([deskWallet.account.address, parseUnits("10000", 6)]);
  await usdc.write.mint([venue.address, parseUnits("100000", 6)]);
  await nvda.write.mint([venue.address, parseUnits("1000", 8)]);
  await usdc.write.approve([treasury.address, parseUnits("10000", 6)], {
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
    fetchUniverseTelemetry: async () => [mockNvdaTelemetry()],
  });

  const ctx: IntelServiceContext = {
    chainId: await publicClient.getChainId(),
    usdcAddress: usdc.address,
    treasuryAddress: treasury.address,
    priceUsdcAtomic,
    publicClient,
    facilitatorWallet: deskWallet,
    agent,
    fetchUniverse: async () => [mockNvdaTelemetry()],
  };

  return {
    publicClient,
    owner,
    deskWallet,
    payerAccount,
    usdc,
    nvda,
    nvdaFeed,
    treasury,
    agent,
    ctx,
  };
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

    const malformedSchemaRes = await handlePaidIntelRequest(
      new Request("https://spillway.local/api/intel/NVDAc", {
        headers: {
          "PAYMENT-SIGNATURE": Buffer.from(JSON.stringify({ x402Version: 1 })).toString("base64"),
        },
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

    let capturedPaymentHeader = "";
    const failingCtx: IntelServiceContext = {
      ...ctx,
      fetchUniverse: async () => {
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

    const firstValid = await handlePaidIntelRequest(
      new Request("https://spillway.local/api/intel/NVDAc", {
        headers: { "PAYMENT-SIGNATURE": capturedPaymentHeader },
      }),
      "NVDAc",
      ctx,
    );
    assert.equal(firstValid.status, 200);
    assert.equal(await usdc.read.balanceOf([treasury.address]), parseUnits("25", 6));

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

  it("NEGATIVE COMPLIANCE: blocks US on Base Mainnet (8453 -> 451), allows testnet (84532) for US judges, and ignores spoofable headers", async () => {
    const blockedMainnet = enforceNonUsExecution(
      new Request("https://spillway.local/api/intel/NVDAc", {
        headers: { "x-vercel-ip-country": "US" },
      }),
      8453,
    );
    assert.ok(blockedMainnet);
    assert.equal(blockedMainnet.status, 451);

    // Base Sepolia testnet uses mock tokens -> MUST allow US judges
    const allowedSepolia = enforceNonUsExecution(
      new Request("https://spillway.local/api/intel/NVDAc", {
        headers: { "x-vercel-ip-country": "US" },
      }),
      84532,
    );
    assert.equal(allowedSepolia, null);

    // Spoofable custom header MUST NOT override or trigger jurisdiction gate
    const ignoredSpoof = enforceNonUsExecution(
      new Request("https://spillway.local/api/intel/NVDAc", {
        headers: { "x-spillway-country": "US" },
      }),
      8453,
    );
    assert.equal(ignoredSpoof, null);

    const allowedSg = enforceNonUsExecution(
      new Request("https://spillway.local/api/intel/NVDAc", {
        headers: { "x-vercel-ip-country": "SG" },
      }),
      8453,
    );
    assert.equal(allowedSg, null);
  });

  it("POSITIVE: paid x402 intel returns signed EIP-191 attestation, stress matrix, ERC-8021 attribution, and invests overflow", async () => {
    const { publicClient, payerAccount, agent, ctx } = await deployX402Fixture(
      parseUnits("60", 6).toString(),
    );

    const first = await payAndFetchIntel({
      url: "https://spillway.local/api/intel/NVDAc",
      payerAccount,
      publicClient,
      fetchFn: (req) => handlePaidIntelRequest(req, "NVDAc", ctx),
    });
    assert.equal(first.status, 200);
    assert.equal(first.body.tier, "PAID_EXECUTION_INTEL_V3");
    assert.equal(first.body.schemaVersion, "spillway.intel.v3");
    assert.equal(first.body.ltvStressMatrix.length, 5);
    assert.equal(first.body.financialRisk.riskProfileType, "ILLUSTRATIVE_STANDARD_BASELINE");
    assert.equal(first.body.financialRisk.maxLtvBps, 3000);
    assert.equal(first.body.financialRisk.freezeTriggerSharePriceUsd, "99.9463");
    assert.equal(first.body.decisionIntelligence.signalScope, "MACHINE_TREASURY_GATE_ONLY");
    assert.equal(first.body.decisionIntelligence.confidenceBasis, "RULE_BASED_HEURISTIC");
    assert.equal(first.body.decisionIntelligence.recommendedAction, "ALLOCATE");
    assert.ok(first.body.decisionIntelligence.invalidationConditions.length >= 3);
    assert.ok(first.body.executionParams.quoteExpiresAt);
    assert.ok(first.body.crossAssetRanking.allRankedAssets.length >= 1);
    assert.equal(first.body.attestation.dataSourceChainId, 8453);
    assert.ok(first.body.attestation.nonce);
    assert.ok(first.body.attestation.expiresAt);

    // Full-payload cryptographic EIP-191 attestation verification (positive + tamper negatives + expiry check)
    assert.equal(await verifyIntelAttestation(first.body), true);
    const tamperedNav = structuredClone(first.body);
    tamperedNav.telemetry.tokenNavUsd = "999.9999";
    assert.equal(await verifyIntelAttestation(tamperedNav), false);
    const tamperedSlippage = structuredClone(first.body);
    tamperedSlippage.executionParams.minRawOut100Usdc50BpsSlippage = "1";
    assert.equal(await verifyIntelAttestation(tamperedSlippage), false);
    const tamperedRanking = structuredClone(first.body);
    tamperedRanking.crossAssetRanking.rotationAdvice = "tampered advice";
    assert.equal(await verifyIntelAttestation(tamperedRanking), false);
    // Expired attestation MUST fail verification
    const pastExpiryMs = Date.parse(first.body.attestation.expiresAt) + 5_000;
    assert.equal(await verifyIntelAttestation(first.body, undefined, pastExpiryMs), false);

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

    // Second 160 USDC x402 payment -> 100 reserve + 120 overflow buys 1.00000000 NVDAc
    ctx.priceUsdcAtomic = parseUnits("160", 6).toString();
    const second = await payAndFetchIntel({
      url: "https://spillway.local/api/intel/NVDAc",
      payerAccount,
      publicClient,
      fetchFn: (req) => handlePaidIntelRequest(req, "NVDAc", ctx),
    });
    assert.equal(second.status, 200);
    assert.equal(second.body.agentCycle.afterHealth.operatingReserve, "100");
    assert.equal(second.body.agentCycle.afterHealth.b20UiShares, "1");
    assert.equal(second.body.agentCycle.strategyDecision.selectedTicker, "NVDAc");
  });

  it("POSITIVE + STRESS: draws working capital, freezes on -40% Chainlink crash, and autonomously deleverages on next x402 revenue", async () => {
    const { publicClient, payerAccount, nvdaFeed, agent, ctx } = await deployX402Fixture(
      parseUnits("700", 6).toString(),
    );

    const buy = await payAndFetchIntel({
      url: "https://spillway.local/api/intel/NVDAc",
      payerAccount,
      publicClient,
      fetchFn: (req) => handlePaidIntelRequest(req, "NVDAc", ctx),
    });
    assert.equal(buy.status, 200);
    assert.equal(buy.body.agentCycle.afterHealth.b20UiShares, "5");

    // Spend 100 USDC operating cost -> draw 100 USDC working capital (LTV = 16.67%)
    await agent.spendOperatingCost(
      "0x000000000000000000000000000000000000dEaD",
      parseUnits("100", 6),
      "opex-rpc",
    );
    const wc = await agent.ensureWorkingCapital(RESERVE_FLOOR, "wc-refill");
    assert.ok(wc);

    // -40% Chainlink NAV crash ($120 -> $72 -> $360 collateral; borrow another 20 -> LTV = 33.34% >= 30%)
    await nvdaFeed.write.updateAnswer([parseUnits("60", 8)]);
    const frozenHealth = await agent.readHealth();
    assert.equal(frozenHealth.creditFrozen, true);

    // Next x402 payment triggers autonomous repayment + deleverage
    ctx.priceUsdcAtomic = parseUnits("10", 6).toString();
    const recovery = await payAndFetchIntel({
      url: "https://spillway.local/api/intel/NVDAc",
      payerAccount,
      publicClient,
      fetchFn: (req) => handlePaidIntelRequest(req, "NVDAc", ctx),
    });
    assert.equal(recovery.status, 200);
    assert.equal(recovery.body.agentCycle.afterHealth.creditFrozen, false);
    assert.ok(recovery.body.agentCycle.afterHealth.currentLtvBps < 3000);
  });
});
