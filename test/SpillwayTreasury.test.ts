import assert from "node:assert/strict";
import { describe, it } from "node:test";
import hre from "hardhat";
import { keccak256, parseUnits, stringToHex, zeroAddress } from "viem";

const POLICY_ID = 1n;
const RESERVE_FLOOR = parseUnits("100", 6); // 100 USDC
const INITIAL_NAV_8 = parseUnits("120", 8); // $120.00 per 1.0 raw NVDAc (Chainlink 8 dec)
const MAX_LTV_BPS = 3000n; // 30%
const REPAYMENT_BPS = 5000n; // 50%
const MAX_ORACLE_DELAY = 86_400n; // 24h Chainlink heartbeat
const MAX_SLIPPAGE_BPS = 100n; // 1.00%

async function deployFixture(repaymentBps = REPAYMENT_BPS, spreadBps = 0n) {
  const { viem } = await hre.network.create();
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
  const nvdaFeed = await viem.deployContract("ChainlinkNavFeedMock", [
    "Coinbase NVDA / USD NAV",
    INITIAL_NAV_8,
    owner.account.address,
  ]);
  const venue = await viem.deployContract("RfqLiquidityVenue", [
    usdc.address,
    spreadBps,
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
    agent.account.address,
    desk.account.address,
    RESERVE_FLOOR,
    MAX_LTV_BPS,
    repaymentBps,
    MAX_ORACLE_DELAY,
    MAX_SLIPPAGE_BPS,
  ]);

  await usdc.write.mint([payer.account.address, parseUnits("10000", 6)]);
  await usdc.write.mint([desk.account.address, parseUnits("10000", 6)]);
  await usdc.write.mint([venue.address, parseUnits("100000", 6)]);
  await nvda.write.mint([venue.address, parseUnits("1000", 8)]);

  await usdc.write.approve([treasury.address, parseUnits("10000", 6)], {
    account: payer.account,
  });
  await usdc.write.approve([treasury.address, parseUnits("10000", 6)], {
    account: desk.account,
  });

  return {
    viem,
    publicClient,
    owner,
    agent,
    desk,
    payer,
    vendor,
    usdc,
    registry,
    nvda,
    nvdaFeed,
    venue,
    treasury,
  };
}

describe("SpillwayTreasury — Hardened Red-to-Green Verification", () => {
  it("NEGATIVE: constructor rejects zero addresses, invalid LTV, invalid oracle delay, and excessive slippage cap", async () => {
    const { viem, agent, desk, usdc, registry, nvda, nvdaFeed, venue } = await deployFixture();

    await assert.rejects(
      viem.deployContract("SpillwayTreasury", [
        zeroAddress,
        nvda.address,
        nvdaFeed.address,
        venue.address,
        registry.address,
        POLICY_ID,
        agent.account.address,
        desk.account.address,
        RESERVE_FLOOR,
        MAX_LTV_BPS,
        REPAYMENT_BPS,
        MAX_ORACLE_DELAY,
        MAX_SLIPPAGE_BPS,
      ]),
      /ZeroAddress/,
    );

    await assert.rejects(
      viem.deployContract("SpillwayTreasury", [
        usdc.address,
        nvda.address,
        nvdaFeed.address,
        venue.address,
        registry.address,
        POLICY_ID,
        agent.account.address,
        desk.account.address,
        RESERVE_FLOOR,
        10_000n,
        REPAYMENT_BPS,
        MAX_ORACLE_DELAY,
        MAX_SLIPPAGE_BPS,
      ]),
      /InvalidConfig/,
    );

    await assert.rejects(
      viem.deployContract("SpillwayTreasury", [
        usdc.address,
        nvda.address,
        nvdaFeed.address,
        venue.address,
        registry.address,
        POLICY_ID,
        agent.account.address,
        desk.account.address,
        RESERVE_FLOOR,
        MAX_LTV_BPS,
        REPAYMENT_BPS,
        10n, // < 60s
        MAX_SLIPPAGE_BPS,
      ]),
      /InvalidConfig/,
    );

    await assert.rejects(
      viem.deployContract("SpillwayTreasury", [
        usdc.address,
        nvda.address,
        nvdaFeed.address,
        venue.address,
        registry.address,
        POLICY_ID,
        agent.account.address,
        desk.account.address,
        RESERVE_FLOOR,
        MAX_LTV_BPS,
        REPAYMENT_BPS,
        MAX_ORACLE_DELAY,
        501n, // > 500 bps cap
      ]),
      /InvalidConfig/,
    );
  });

  it("NEGATIVE: reverts ReserveFloorProtected below floor, rejects dust, and rejects non-agent", async () => {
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

    await treasury.write.depositRevenue([parseUnits("41", 6), memo], {
      account: payer.account,
    });

    await assert.rejects(
      treasury.write.investOverflow([parseUnits("1", 6), 1n, memo], {
        account: payer.account,
      }),
      /OnlyAgent/,
    );

    // 1 wei USDC buys 0 raw B20 at $120/share -> venue/treasury reverts
    await assert.rejects(
      treasury.write.investOverflow([1n, 0n, memo], {
        account: agent.account,
      }),
      /VenueSlippageExceeded|ZeroOutputAmount/,
    );
  });

  it("POSITIVE & NEGATIVE VENUE SLIPPAGE: 15 bps spread succeeds with 2-arg Memo; 250 bps toxic spread reverts ExcessiveVenueSlippage", async () => {
    const { publicClient, agent, payer, usdc, nvda, venue, treasury } = await deployFixture(
      REPAYMENT_BPS,
      15n,
    );
    const memo = keccak256(stringToHex("x402-venue-001"));

    await usdc.write.transfer([treasury.address, parseUnits("220", 6)], {
      account: payer.account,
    });
    await treasury.write.syncUnallocatedRevenue([memo], { account: agent.account });

    // Toxic 250 bps venue spread exceeds Treasury's 100 bps Chainlink slippage cap -> REVERT
    await venue.write.setSpreadBps([250n]);
    await assert.rejects(
      treasury.write.investOverflow([parseUnits("120", 6), 1n, memo], {
        account: agent.account,
      }),
      /ExcessiveVenueSlippage/,
    );

    // Restore healthy 15 bps spread -> SUCCEEDS and emits B20 Memo
    await venue.write.setSpreadBps([15n]);
    const txHash = await treasury.write.investOverflow([parseUnits("120", 6), 1n, memo], {
      account: agent.account,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    assert.equal(receipt.status, "success");

    const health = await treasury.read.getHealth();
    assert.equal(health.operatingReserve, RESERVE_FLOOR);
    assert.ok(health.b20RawBalance > 0n);
    assert.ok(health.collateralValueUsdc >= parseUnits("119", 6));

    // Verify 2-arg Memo event emitted by B20SpecToken
    const memoLogs = await publicClient.getContractEvents({
      address: nvda.address,
      abi: nvda.abi,
      eventName: "Memo",
      fromBlock: receipt.blockNumber,
      toBlock: receipt.blockNumber,
    });
    assert.equal(memoLogs.length, 1);
    assert.equal(memoLogs[0].args.memo, memo);
  });

  it("NEGATIVE ORACLE GUARDS: reverts StaleOraclePrice on expired heartbeat and InvalidOracleRound on bad round", async () => {
    const { publicClient, agent, payer, nvda, nvdaFeed, venue, treasury } = await deployFixture();
    const memo = keccak256(stringToHex("oracle-guard"));

    await treasury.write.depositRevenue([parseUnits("220", 6), memo], {
      account: payer.account,
    });

    // Inject stale updatedAt (> 86400s old)
    const block = await publicClient.getBlock();
    const staleTimestamp = block.timestamp - MAX_ORACLE_DELAY - 120n;
    await nvdaFeed.write.setRoundData([2n, INITIAL_NAV_8, staleTimestamp, 2n]);

    let health = await treasury.read.getHealth();
    assert.equal(health.oracleStale, true);
    assert.equal(health.creditFrozen, true);

    await assert.rejects(
      treasury.write.investOverflow([parseUnits("120", 6), 1n, memo], {
        account: agent.account,
      }),
      /StaleOraclePrice/,
    );

    // Direct permissionless venue buy against stale oracle MUST also revert StaleOracleAnswer
    await assert.rejects(
      venue.write.buyB20([nvda.address, parseUnits("120", 6), 1n, memo], {
        account: payer.account,
      }),
      /StaleOracleAnswer/,
    );

    // Inject incomplete round (answeredInRound < roundId) -> InvalidOracleRound
    await nvdaFeed.write.setRoundData([3n, INITIAL_NAV_8, block.timestamp, 2n]);
    await assert.rejects(
      treasury.write.investOverflow([parseUnits("120", 6), 1n, memo], {
        account: agent.account,
      }),
      /InvalidOracleRound/,
    );

    // Inject non-positive answer -> InvalidOracleRound
    await nvdaFeed.write.setRoundData([4n, 0n, block.timestamp, 4n]);
    await assert.rejects(
      treasury.write.investOverflow([parseUnits("120", 6), 1n, memo], {
        account: agent.account,
      }),
      /InvalidOracleRound/,
    );

    // Fresh round restores normal operation
    await nvdaFeed.write.updateAnswer([INITIAL_NAV_8]);
    health = await treasury.read.getHealth();
    assert.equal(health.oracleStale, false);
    assert.equal(health.creditFrozen, false);
  });

  it("NEGATIVE: PolicyRegistry block and isPaused(0) block investOverflow", async () => {
    const { agent, payer, registry, nvda, treasury } = await deployFixture();
    const memo = keccak256(stringToHex("policy-test"));

    await treasury.write.depositRevenue([parseUnits("220", 6), memo], {
      account: payer.account,
    });

    await nvda.write.setFeaturePaused([0, true]);
    await assert.rejects(
      treasury.write.investOverflow([parseUnits("120", 6), 1n, memo], {
        account: agent.account,
      }),
      /B20TokenPaused/,
    );
    await nvda.write.setFeaturePaused([0, false]);

    await registry.write.setBlocked([POLICY_ID, treasury.address, true]);
    await assert.rejects(
      treasury.write.investOverflow([parseUnits("120", 6), 1n, memo], {
        account: agent.account,
      }),
      /B20PolicyBlocked/,
    );
  });

  it("WORKING CAPITAL & CRASH RECOVERY: enforces LTV < 30%, freezes on -40% Chainlink drop, and recovers via deleverageB20", async () => {
    const { agent, desk, payer, vendor, usdc, nvdaFeed, treasury } = await deployFixture();
    const memo = keccak256(stringToHex("wc-crash-001"));

    await treasury.write.depositRevenue([parseUnits("1300", 6), memo], {
      account: payer.account,
    });
    await treasury.write.investOverflow([parseUnits("1200", 6), 1n, memo], {
      account: agent.account,
    });

    // Borrow 360 USDC on $1200 collateral -> LTV = 30.00% >= 30% -> REVERT
    await assert.rejects(
      treasury.write.drawWorkingCapital([parseUnits("360", 6), memo], {
        account: agent.account,
      }),
      /CollateralLtvExceeded/,
    );

    // Borrow 300 USDC -> LTV = 25.00% < 30% -> PASS
    await treasury.write.drawWorkingCapital([parseUnits("300", 6), memo], {
      account: agent.account,
    });

    // Self-burn protection on spendOperatingCost
    await assert.rejects(
      treasury.write.spendOperatingCost([treasury.address, parseUnits("10", 6), memo], {
        account: agent.account,
      }),
      /InvalidRecipient/,
    );

    await treasury.write.spendOperatingCost([vendor.account.address, parseUnits("50", 6), memo], {
      account: agent.account,
    });
    assert.equal(await usdc.read.balanceOf([vendor.account.address]), parseUnits("50", 6));

    // Lender CANNOT unwind when credit is healthy -> reverts OnlyAgent
    await assert.rejects(
      treasury.write.deleverageB20([parseUnits("1", 8), memo], {
        account: desk.account,
      }),
      /OnlyAgent/,
    );

    // -40% Chainlink NAV drop ($120 -> $72 -> $720 collateral -> LTV = 41.67% >= 30%)
    await nvdaFeed.write.updateAnswer([parseUnits("72", 8)]);
    let health = await treasury.read.getHealth();
    assert.equal(health.creditFrozen, true);

    await treasury.write.depositRevenue([parseUnits("200", 6), memo], {
      account: payer.account,
    });
    // Re-trigger freeze at $36 -> LTV = 55.56%
    await nvdaFeed.write.updateAnswer([parseUnits("36", 8)]);
    await assert.rejects(
      treasury.write.investOverflow([parseUnits("50", 6), 1n, memo], {
        account: agent.account,
      }),
      /CreditFrozen/,
    );

    // Restore to $72 (still frozen: $200 debt / $720 collateral -> repay 100 -> $100/$720 healthy, OR lender unwinds while frozen!)
    await nvdaFeed.write.updateAnswer([parseUnits("72", 8)]);
    // At $72 ($720 collateral) and $200 remaining debt (after 50% of $200 deposit repaid $100), LTV is 27.78% (unfrozen);
    // drop to $60 ($600 collateral, LTV = 33.33% >= 30% -> frozen) to verify liquidityDesk emergency self-liquidation!
    await nvdaFeed.write.updateAnswer([parseUnits("60", 8)]);
    assert.equal((await treasury.read.getHealth()).creditFrozen, true);
    await treasury.write.deleverageB20([parseUnits("1", 8), memo], {
      account: desk.account,
    });
    // Restore to $72 and repay remaining debt from surplus + agent unwinds 1 more NVDAc
    await nvdaFeed.write.updateAnswer([parseUnits("72", 8)]);
    const deskBeforeRepay = await usdc.read.balanceOf([desk.account.address]);
    await treasury.write.repayDebt([parseUnits("100", 6), memo], {
      account: agent.account,
    });
    assert.ok((await usdc.read.balanceOf([desk.account.address])) > deskBeforeRepay);

    await treasury.write.deleverageB20([parseUnits("1", 8), memo], {
      account: agent.account,
    });
    health = await treasury.read.getHealth();
    assert.equal(health.debtUsdc, 0n);
    assert.equal(health.b20UiShares, parseUnits("8", 8));
    assert.ok(health.investableSurplus > 0n);
  });

  it("B20 CORPORATE ACTION: blocks split race until Chainlink advances roundId and syncMultiplierAnchor runs", async () => {
    const { agent, payer, nvda, nvdaFeed, treasury } = await deployFixture();
    const memo = keccak256(stringToHex("b20-split-001"));

    await treasury.write.depositRevenue([parseUnits("220", 6), memo], {
      account: payer.account,
    });
    await treasury.write.investOverflow([parseUnits("120", 6), 1n, memo], {
      account: agent.account,
    });

    // 8:1 split happens on B20 before Chainlink publishes a new round
    await nvda.write.updateUIMultiplier([
      parseUnits("8", 18),
      1n,
      "8-for-1 Stock Split",
      "https://base.org/stocks",
    ]);

    let health = await treasury.read.getHealth();
    assert.equal(health.priceStale, true);
    assert.equal(health.creditFrozen, true);

    // Borrowing MUST revert StalePriceAfterMultiplierChange
    await assert.rejects(
      treasury.write.drawWorkingCapital([parseUnits("10", 6), memo], {
        account: agent.account,
      }),
      /StalePriceAfterMultiplierChange/,
    );

    // Non-owner calling syncMultiplierAnchor MUST revert OnlyOwner (selector 0x5fc483c5)
    await assert.rejects(
      treasury.write.syncMultiplierAnchor([nvda.address], { account: agent.account }),
      /OnlyOwner|0x5fc483c5/,
    );

    // Syncing anchor BEFORE Chainlink publishes a newer roundId MUST revert OracleRoundNotUpdated
    await assert.rejects(
      treasury.write.syncMultiplierAnchor([nvda.address]),
      /OracleRoundNotUpdated/,
    );

    // Chainlink publishes post-split round (same $120 per raw token = $15 per UI share across 8 UI shares)
    await nvdaFeed.write.updateAnswer([parseUnits("120", 8)]);
    await treasury.write.syncMultiplierAnchor([nvda.address]);

    health = await treasury.read.getHealth();
    assert.equal(health.priceStale, false);
    assert.equal(health.creditFrozen, false);
    assert.equal(health.b20RawBalance, parseUnits("1", 8));
    assert.equal(health.b20UiShares, parseUnits("8", 8));
    assert.equal(health.referencePriceUsdc, parseUnits("15", 6));
    assert.equal(health.collateralValueUsdc, parseUnits("120", 6));
  });

  it("MULTI-ASSET PORTFOLIO: registers SNDKc (8x multiplier) and accumulates via investOverflowAsset", async () => {
    const { viem, owner, agent, payer, registry, venue, treasury } = await deployFixture(
      REPAYMENT_BPS,
      15n,
    );
    const memo = keccak256(stringToHex("multi-asset-sndk"));

    const sndk = await viem.deployContract("B20SpecToken", [
      "SanDisk Tokenized Stock",
      "SNDKc",
      registry.address,
      POLICY_ID,
    ]);
    await sndk.write.updateUIMultiplier([parseUnits("8", 18), 1n, "8:1 split", "https://base.org"]);
    const sndkFeed = await viem.deployContract("ChainlinkNavFeedMock", [
      "Coinbase SNDK / USD NAV",
      parseUnits("800", 8), // $800 per raw token = $100 per UI share
      owner.account.address,
    ]);
    await venue.write.setAssetOracle([sndk.address, sndkFeed.address]);
    await sndk.write.mint([venue.address, parseUnits("100", 8)]);
    await treasury.write.registerAsset([sndk.address, sndkFeed.address]);

    await treasury.write.depositRevenue([parseUnits("300", 6), memo], {
      account: payer.account,
    });
    await treasury.write.investOverflowAsset([sndk.address, parseUnits("200", 6), 1n, memo], {
      account: agent.account,
    });

    const portfolio = await treasury.read.getPortfolio();
    assert.equal(portfolio.length, 2);
    const sndkPos = portfolio.find((p) => p.symbol === "SNDKc");
    assert.ok(sndkPos);
    assert.equal(sndkPos.impliedSharePriceUsdc, parseUnits("100", 6));
    assert.ok(sndkPos.uiShares >= parseUnits("1.99", 8));
    assert.ok(sndkPos.collateralValueUsdc >= parseUnits("199", 6));

    // ZERO-DEBT ISOLATION: pausing SNDKc while debtUsdc == 0 MUST NOT block accumulating healthy NVDAc,
    // while still blocking new debt draws against unhealthy held collateral!
    await sndk.write.setFeaturePaused([0, true]);
    assert.equal((await treasury.read.getHealth()).creditFrozen, false);

    await treasury.write.depositRevenue([parseUnits("150", 6), memo], {
      account: payer.account,
    });
    await treasury.write.investOverflow([parseUnits("120", 6), 1n, memo], {
      account: agent.account,
    });
    await assert.rejects(
      treasury.write.drawWorkingCapital([parseUnits("10", 6), memo], {
        account: agent.account,
      }),
      /B20TokenPaused/,
    );
  });

  it("PUBLIC FAUCET: MockUSDC.claimFaucet mints 10 USDC and enforces 1-hour cooldown", async () => {
    const { vendor, usdc } = await deployFixture();
    assert.equal(await usdc.read.balanceOf([vendor.account.address]), 0n);
    await usdc.write.claimFaucet({ account: vendor.account });
    assert.equal(await usdc.read.balanceOf([vendor.account.address]), parseUnits("10", 6));

    await assert.rejects(
      usdc.write.claimFaucet({ account: vendor.account }),
      /FaucetCooldownActive|0x/,
    );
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

    await treasury.write.repayDebt([parseUnits("999999", 6), memo], {
      account: agent.account,
    });
    health = await treasury.read.getHealth();
    assert.equal(health.debtUsdc, 0n);
    assert.equal(health.investableSurplus, parseUnits("50", 6));
  });
});
