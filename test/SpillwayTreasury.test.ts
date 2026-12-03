import assert from "node:assert/strict";
import { describe, it } from "node:test";
import hre from "hardhat";
import { keccak256, stringToHex, parseUnits, zeroAddress } from "viem";

const POLICY_ID = 1n;
const RESERVE_FLOOR = parseUnits("100", 6); // 100 USDC
const INITIAL_PRICE = parseUnits("120", 6); // 120 USDC per 1.0 UI share
const MAX_LTV_BPS = 3000n; // 30%
const REPAYMENT_BPS = 5000n; // 50%

async function deployFixture(repaymentBps = REPAYMENT_BPS) {
  const { viem } = await hre.network.connect();
  const [owner, agent, desk, payer, vendor] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();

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
    agent.account.address,
    desk.account.address,
    RESERVE_FLOOR,
    MAX_LTV_BPS,
    repaymentBps,
    INITIAL_PRICE,
  ]);

  await usdc.write.mint([payer.account.address, parseUnits("10000", 6)]);
  await usdc.write.mint([desk.account.address, parseUnits("10000", 6)]);
  await nvda.write.mint([desk.account.address, parseUnits("1000", 8)]);

  await usdc.write.approve([treasury.address, parseUnits("10000", 6)], {
    account: payer.account,
  });
  await usdc.write.approve([treasury.address, parseUnits("10000", 6)], {
    account: desk.account,
  });
  await nvda.write.approve([treasury.address, parseUnits("1000", 8)], {
    account: desk.account,
  });

  return { viem, publicClient, owner, agent, desk, payer, vendor, usdc, registry, nvda, treasury };
}

describe("SpillwayTreasury — Hardened Red-to-Green Verification", () => {
  it("NEGATIVE: constructor rejects zero addresses, invalid LTV, and repaymentBps > 10000", async () => {
    const { viem, agent, desk, usdc, registry, nvda } = await deployFixture();

    await assert.rejects(
      viem.deployContract("SpillwayTreasury", [
        zeroAddress,
        nvda.address,
        registry.address,
        POLICY_ID,
        agent.account.address,
        desk.account.address,
        RESERVE_FLOOR,
        MAX_LTV_BPS,
        REPAYMENT_BPS,
        INITIAL_PRICE,
      ]),
      /ZeroAddress/,
    );

    await assert.rejects(
      viem.deployContract("SpillwayTreasury", [
        usdc.address,
        nvda.address,
        registry.address,
        POLICY_ID,
        agent.account.address,
        desk.account.address,
        RESERVE_FLOOR,
        10_000n,
        REPAYMENT_BPS,
        INITIAL_PRICE,
      ]),
      /InvalidConfig/,
    );

    await assert.rejects(
      viem.deployContract("SpillwayTreasury", [
        usdc.address,
        nvda.address,
        registry.address,
        POLICY_ID,
        agent.account.address,
        desk.account.address,
        RESERVE_FLOOR,
        MAX_LTV_BPS,
        10_001n,
        INITIAL_PRICE,
      ]),
      /InvalidConfig/,
    );
  });

  it("NEGATIVE: reverts ReserveFloorProtected below floor, ZeroOutputAmount on dust, and rejects non-agent", async () => {
    const { agent, payer, treasury } = await deployFixture();
    const memo = keccak256(stringToHex("x402-inv-001"));

    await treasury.write.depositRevenue([parseUnits("60", 6), memo], {
      account: payer.account,
    });

    await assert.rejects(
      treasury.write.investOverflow([parseUnits("10", 6), 1n, memo], {
        account: agent.account,
      }),
      /ReserveFloorProtected/,
    );

    // Non-agent cannot invest
    await assert.rejects(
      treasury.write.investOverflow([parseUnits("10", 6), 1n, memo], {
        account: payer.account,
      }),
      /OnlyAgent/,
    );

    // Top up surplus, then test dust (1 wei USDC < 1e-8 share = 0.0000012 USDC) -> ZeroOutputAmount
    await treasury.write.depositRevenue([parseUnits("60", 6), memo], {
      account: payer.account,
    });
    await assert.rejects(
      treasury.write.investOverflow([1n, 0n, memo], {
        account: agent.account,
      }),
      /ZeroOutputAmount/,
    );
  });

  it("POSITIVE: direct USDC transfer syncs via syncUnallocatedRevenue and buys B20 with 2-arg Memo", async () => {
    const { publicClient, agent, desk, payer, usdc, nvda, treasury } = await deployFixture();
    const memoSync = keccak256(stringToHex("x402-payto-settlement"));
    const memoBuy = keccak256(stringToHex("b20-buy-nvda-001"));

    const deskUsdcBefore = await usdc.read.balanceOf([desk.account.address]);

    // Simulate x402 facilitator direct USDC transfer to treasury
    await usdc.write.transfer([treasury.address, parseUnits("220", 6)], {
      account: payer.account,
    });
    await treasury.write.syncUnallocatedRevenue([memoSync]);

    const investTx = await treasury.write.investOverflow([parseUnits("120", 6), 1n, memoBuy], {
      account: agent.account,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash: investTx });

    const health = await treasury.read.getHealth();
    assert.equal(health.operatingReserve, RESERVE_FLOOR);
    assert.equal(health.investableSurplus, 0n);
    assert.equal(health.b20UiShares, parseUnits("1", 8));

    // Verify real USDC balances
    assert.equal(await usdc.read.balanceOf([treasury.address]), RESERVE_FLOOR);
    assert.equal(
      await usdc.read.balanceOf([desk.account.address]),
      deskUsdcBefore + parseUnits("120", 6),
    );

    // Verify 2-arg Base B20 Memo(caller, memo)
    const memoLogs = await publicClient.getContractEvents({
      address: nvda.address,
      abi: nvda.abi,
      eventName: "Memo",
      fromBlock: receipt.blockNumber,
      toBlock: receipt.blockNumber,
    });
    assert.equal(memoLogs.length, 1);
    assert.equal(memoLogs[0].args.caller?.toLowerCase(), treasury.address.toLowerCase());
    assert.equal(memoLogs[0].args.memo, memoBuy);
  });

  it("NEGATIVE: PolicyRegistry block and isPaused(0) block investOverflow", async () => {
    const { agent, desk, payer, registry, nvda, treasury } = await deployFixture();
    const memo = keccak256(stringToHex("x402-policy-check"));

    await treasury.write.depositRevenue([parseUnits("220", 6), memo], {
      account: payer.account,
    });

    await registry.write.setBlocked([POLICY_ID, treasury.address, true]);
    assert.equal((await treasury.read.getHealth()).creditFrozen, true);
    await assert.rejects(
      treasury.write.investOverflow([parseUnits("120", 6), 1n, memo], {
        account: agent.account,
      }),
      /B20PolicyBlocked/,
    );
    await registry.write.setBlocked([POLICY_ID, treasury.address, false]);

    // Blocking liquidityDesk also reflects in getHealth().creditFrozen and blocks investOverflow
    await registry.write.setBlocked([POLICY_ID, desk.account.address, true]);
    assert.equal((await treasury.read.getHealth()).creditFrozen, true);
    await assert.rejects(
      treasury.write.investOverflow([parseUnits("120", 6), 1n, memo], {
        account: agent.account,
      }),
      /B20PolicyBlocked/,
    );
    await registry.write.setBlocked([POLICY_ID, desk.account.address, false]);
    assert.equal((await treasury.read.getHealth()).creditFrozen, false);

    await nvda.write.setFeaturePaused([0, true]);
    assert.equal((await treasury.read.getHealth()).creditFrozen, true);
    await assert.rejects(
      treasury.write.investOverflow([parseUnits("120", 6), 1n, memo], {
        account: agent.account,
      }),
      /B20TokenPaused/,
    );
  });

  it("2.3 WORKING CAPITAL: enforces LTV < 30%, blocks self-burn spend, freezes on -40% drop, and recovers via deleverageB20", async () => {
    const { agent, desk, payer, vendor, usdc, treasury } = await deployFixture();
    const memo = keccak256(stringToHex("x402-wc-001"));

    await treasury.write.depositRevenue([parseUnits("1300", 6), memo], {
      account: payer.account,
    });
    await treasury.write.investOverflow([parseUnits("1200", 6), 1n, memo], {
      account: agent.account,
    });

    // Negative: draw >= 30% LTV (360 USDC on 1200 USDC collateral = 30.00%) -> CollateralLtvExceeded
    await assert.rejects(
      treasury.write.drawWorkingCapital([parseUnits("360", 6), memo], {
        account: agent.account,
      }),
      /CollateralLtvExceeded/,
    );

    // Positive: draw 300 USDC (25% LTV)
    await treasury.write.drawWorkingCapital([parseUnits("300", 6), memo], {
      account: agent.account,
    });

    // Negative: spendOperatingCost rejects address(this) self-burn
    await assert.rejects(
      treasury.write.spendOperatingCost([treasury.address, parseUnits("10", 6), memo], {
        account: agent.account,
      }),
      /InvalidRecipient/,
    );

    // Positive: pay vendor 50 USDC operating cost and verify real balance
    await treasury.write.spendOperatingCost([vendor.account.address, parseUnits("50", 6), memo], {
      account: agent.account,
    });
    assert.equal(await usdc.read.balanceOf([vendor.account.address]), parseUnits("50", 6));

    // -40% collateral drop ($120 -> $72/share; $720 collateral -> LTV = 41.67% >= 30%)
    await treasury.write.setReferencePrice([parseUnits("72", 6)]);
    let health = await treasury.read.getHealth();
    assert.equal(health.creditFrozen, true);

    // InvestOverflow is blocked while creditFrozen is true
    await treasury.write.depositRevenue([parseUnits("200", 6), memo], {
      account: payer.account,
    });
    // 200 USDC -> 100 USDC to debt (debt=200 -> LTV=27.78% < 30%), 100 USDC to surplus; test CreditFrozen right before repayment:
    // Re-trigger freeze with another -50% drop ($72 -> $36 -> $360 collateral -> LTV=55.56%)
    await treasury.write.setReferencePrice([parseUnits("36", 6)]);
    assert.equal((await treasury.read.getHealth()).creditFrozen, true);
    await assert.rejects(
      treasury.write.investOverflow([parseUnits("50", 6), 1n, memo], {
        account: agent.account,
      }),
      /CreditFrozen/,
    );
    // Restore to $72/share for debt recovery steps
    await treasury.write.setReferencePrice([parseUnits("72", 6)]);

    health = await treasury.read.getHealth();
    assert.equal(health.debtUsdc, parseUnits("200", 6));
    assert.equal(health.investableSurplus, parseUnits("100", 6));

    const deskBeforeRepay = await usdc.read.balanceOf([desk.account.address]);
    await treasury.write.repayDebt([parseUnits("100", 6), memo], {
      account: agent.account,
    });
    assert.equal(
      await usdc.read.balanceOf([desk.account.address]),
      deskBeforeRepay + parseUnits("100", 6),
    );

    health = await treasury.read.getHealth();
    assert.equal(health.debtUsdc, parseUnits("100", 6));
    assert.equal(health.creditFrozen, false);

    // Unwind 2 NVDAc via deleverageB20 ($144 proceeds -> pays remaining $100 debt + $44 to surplus)
    await treasury.write.deleverageB20([parseUnits("2", 8), memo], {
      account: agent.account,
    });
    health = await treasury.read.getHealth();
    assert.equal(health.debtUsdc, 0n);
    assert.equal(health.b20UiShares, parseUnits("8", 8));
    assert.equal(health.investableSurplus, parseUnits("44", 6));
  });

  it("B20 CORPORATE ACTION: blocks phantom 8x collateral after split until price re-anchored", async () => {
    const { agent, payer, nvda, treasury } = await deployFixture();
    const memo = keccak256(stringToHex("b20-split-001"));

    await treasury.write.depositRevenue([parseUnits("220", 6), memo], {
      account: payer.account,
    });
    await treasury.write.investOverflow([parseUnits("120", 6), 1n, memo], {
      account: agent.account,
    });

    // 8:1 split happens on-chain before referencePriceUsdc is updated
    await nvda.write.updateUIMultiplier([
      parseUnits("8", 18),
      1n,
      "8-for-1 Stock Split",
      "https://base.org/stocks",
    ]);

    let health = await treasury.read.getHealth();
    assert.equal(health.priceStale, true);
    assert.equal(health.creditFrozen, true);

    // Borrowing against phantom 8x collateral MUST revert
    await assert.rejects(
      treasury.write.drawWorkingCapital([parseUnits("100", 6), memo], {
        account: agent.account,
      }),
      /StalePriceAfterMultiplierChange/,
    );

    // Re-anchor price to $15/share -> unfreezes & keeps exact $120 valuation
    await treasury.write.setReferencePrice([parseUnits("15", 6)]);
    health = await treasury.read.getHealth();
    assert.equal(health.priceStale, false);
    assert.equal(health.creditFrozen, false);
    assert.equal(health.b20RawBalance, parseUnits("1", 8));
    assert.equal(health.b20UiShares, parseUnits("8", 8));
    assert.equal(health.collateralValueUsdc, parseUnits("120", 6));
  });

  it("CONFIG EDGE CASE: repaymentBps = 0 does NOT invert and repayDebt clamps oversized amount to debtUsdc", async () => {
    const { agent, payer, treasury } = await deployFixture(0n);
    const memo = keccak256(stringToHex("zero-bps"));

    await treasury.write.depositRevenue([parseUnits("1300", 6), memo], {
      account: payer.account,
    });
    await treasury.write.investOverflow([parseUnits("1200", 6), 1n, memo], {
      account: agent.account,
    });
    await treasury.write.drawWorkingCapital([parseUnits("100", 6), memo], {
      account: agent.account,
    });

    await treasury.write.depositRevenue([parseUnits("150", 6), memo], {
      account: payer.account,
    });
    let health = await treasury.read.getHealth();
    assert.equal(health.debtUsdc, parseUnits("100", 6));
    assert.equal(health.investableSurplus, parseUnits("150", 6));

    // Passing 999999 USDC (> investableSurplus 150) clamps to debtUsdc (100 USDC) BEFORE surplus check
    await treasury.write.repayDebt([parseUnits("999999", 6), memo], {
      account: agent.account,
    });
    health = await treasury.read.getHealth();
    assert.equal(health.debtUsdc, 0n);
    assert.equal(health.investableSurplus, parseUnits("50", 6));
  });
});
