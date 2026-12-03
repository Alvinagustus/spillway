import assert from "node:assert/strict";
import { describe, it } from "node:test";
import hre from "hardhat";
import { keccak256, stringToHex, parseUnits } from "viem";

const POLICY_ID = keccak256(stringToHex("BASE_NON_US_B20_POLICY_V1"));
const RESERVE_FLOOR = parseUnits("100", 6); // 100 USDC
const INITIAL_PRICE = parseUnits("120", 6); // 120 USDC per 1.0 UI share
const MAX_LTV_BPS = 3000n; // 30%
const REPAYMENT_BPS = 5000n; // 50%

async function deployFixture() {
  const { viem } = await hre.network.connect();
  const [owner, agent, desk, payer, vendor] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();

  const usdc = await viem.deployContract("MockUSDC");
  const nvda = await viem.deployContract("B20SpecToken", [
    "NVIDIA Tokenized Stock",
    "NVDAc",
    POLICY_ID,
  ]);
  const treasury = await viem.deployContract("SpillwayTreasury", [
    usdc.address,
    nvda.address,
    POLICY_ID,
    agent.account.address,
    desk.account.address,
    RESERVE_FLOOR,
    MAX_LTV_BPS,
    REPAYMENT_BPS,
    INITIAL_PRICE,
  ]);

  // Fund payer with USDC and liquidity desk with B20 + USDC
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

  return { viem, publicClient, owner, agent, desk, payer, vendor, usdc, nvda, treasury };
}

describe("SpillwayTreasury — Red-to-Green Verification", () => {
  it("NEGATIVE: reverts with ReserveFloorProtected when investing before reserve floor is met", async () => {
    const { agent, payer, treasury } = await deployFixture();
    const memo = keccak256(stringToHex("x402-inv-001"));

    // Deposit 60 USDC (below 100 USDC floor)
    await treasury.write.depositRevenue([parseUnits("60", 6), memo], {
      account: payer.account,
    });

    const health = await treasury.read.getHealth();
    assert.equal(health.operatingReserve, parseUnits("60", 6));
    assert.equal(health.investableSurplus, 0n);

    await assert.rejects(
      treasury.write.investOverflow([parseUnits("10", 6), memo], {
        account: agent.account,
      }),
      /ReserveFloorProtected/,
    );
  });

  it("POSITIVE: fills operating reserve first, routes overflow to B20 with Memo event", async () => {
    const { publicClient, agent, payer, nvda, treasury } = await deployFixture();
    const memo1 = keccak256(stringToHex("x402-inv-002"));
    const memo2 = keccak256(stringToHex("b20-buy-nvda-001"));

    // Deposit 220 USDC -> 100 to reserve, 120 to surplus
    await treasury.write.depositRevenue([parseUnits("220", 6), memo1], {
      account: payer.account,
    });

    const investTx = await treasury.write.investOverflow([parseUnits("120", 6), memo2], {
      account: agent.account,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash: investTx });
    assert.equal(receipt.status, "success");

    const health = await treasury.read.getHealth();
    assert.equal(health.operatingReserve, RESERVE_FLOOR);
    assert.equal(health.investableSurplus, 0n);
    assert.equal(health.b20UiShares, parseUnits("1", 8)); // 1.00000000 NVDAc

    const memoLogs = await publicClient.getContractEvents({
      address: nvda.address,
      abi: nvda.abi,
      eventName: "Memo",
      fromBlock: receipt.blockNumber,
      toBlock: receipt.blockNumber,
    });
    assert.equal(memoLogs.length, 1);
    assert.equal(memoLogs[0].args.memo, memo2);
  });

  it("NEGATIVE: blocks B20 overflow investment when policy blocks treasury or token is paused", async () => {
    const { agent, payer, nvda, treasury } = await deployFixture();
    const memo = keccak256(stringToHex("x402-inv-003"));

    await treasury.write.depositRevenue([parseUnits("220", 6), memo], {
      account: payer.account,
    });

    // Policy block
    await nvda.write.setBlocked([treasury.address, true]);
    await assert.rejects(
      treasury.write.investOverflow([parseUnits("120", 6), memo], {
        account: agent.account,
      }),
      /B20PolicyBlocked/,
    );
    await nvda.write.setBlocked([treasury.address, false]);

    // Pause token
    await nvda.write.setPaused([true]);
    await assert.rejects(
      treasury.write.investOverflow([parseUnits("120", 6), memo], {
        account: agent.account,
      }),
      /B20TokenPaused/,
    );
  });

  it("2.3 WORKING CAPITAL: enforces 30% LTV cap, freezes on collateral drop, auto-repays from revenue", async () => {
    const { agent, payer, vendor, treasury } = await deployFixture();
    const memo = keccak256(stringToHex("x402-wc-001"));

    // Build collateral: 100 reserve + 1200 surplus -> buy 10 NVDAc ($1200 collateral)
    await treasury.write.depositRevenue([parseUnits("1300", 6), memo], {
      account: payer.account,
    });
    await treasury.write.investOverflow([parseUnits("1200", 6), memo], {
      account: agent.account,
    });

    // Negative: draw 400 USDC (> 30% of $1200 = $360) -> reverts CollateralLtvExceeded
    await assert.rejects(
      treasury.write.drawWorkingCapital([parseUnits("400", 6), memo], {
        account: agent.account,
      }),
      /CollateralLtvExceeded/,
    );

    // Positive: draw 300 USDC (25% LTV) -> succeeds and boosts operating reserve
    await treasury.write.drawWorkingCapital([parseUnits("300", 6), memo], {
      account: agent.account,
    });
    let health = await treasury.read.getHealth();
    assert.equal(health.debtUsdc, parseUnits("300", 6));
    assert.equal(health.currentLtvBps, 2500n);
    assert.equal(health.creditFrozen, false);

    // Pay 50 USDC operating expense from reserve
    await treasury.write.spendOperatingCost([vendor.account.address, parseUnits("50", 6), memo], {
      account: agent.account,
    });

    // Simulate -40% collateral drop ($120 -> $72/share; $720 collateral -> LTV = 41.66% > 30%)
    await treasury.write.setReferencePrice([parseUnits("72", 6)]);
    health = await treasury.read.getHealth();
    assert.equal(health.creditFrozen, true);
    assert.ok(health.currentLtvBps > MAX_LTV_BPS);

    // Further draw is blocked
    await assert.rejects(
      treasury.write.drawWorkingCapital([parseUnits("10", 6), memo], {
        account: agent.account,
      }),
      /CollateralLtvExceeded/,
    );

    // Next x402 revenue (200 USDC) routes 50% (100 USDC) to debt repayment, 50% to surplus
    await treasury.write.depositRevenue([parseUnits("200", 6), memo], {
      account: payer.account,
    });
    health = await treasury.read.getHealth();
    assert.equal(health.debtUsdc, parseUnits("200", 6));
    assert.equal(health.investableSurplus, parseUnits("100", 6));
  });

  it("B20 CORPORATE ACTION: 8:1 uiMultiplier split scales balanceOfUI 8x without breaking valuation", async () => {
    const { agent, payer, nvda, treasury } = await deployFixture();
    const memo = keccak256(stringToHex("b20-split-001"));

    await treasury.write.depositRevenue([parseUnits("220", 6), memo], {
      account: payer.account,
    });
    await treasury.write.investOverflow([parseUnits("120", 6), memo], {
      account: agent.account,
    });

    // Execute 8:1 split (like live Base Mainnet SNDKc) and adjust per-share price 120 -> 15
    await nvda.write.updateUIMultiplier([
      parseUnits("8", 18),
      1n,
      "8-for-1 Stock Split",
      "https://base.org/stocks",
    ]);
    await treasury.write.setReferencePrice([parseUnits("15", 6)]);

    const health = await treasury.read.getHealth();
    assert.equal(health.b20RawBalance, parseUnits("1", 8));
    assert.equal(health.b20UiShares, parseUnits("8", 8));
    assert.equal(health.collateralValueUsdc, parseUnits("120", 6));
  });
});
