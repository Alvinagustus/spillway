import hre from "hardhat";
import { parseEther, parseUnits, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { resolveAgentBuilderCode } from "../src/agent/builderCode.js";
import { fetchAllB20Telemetry } from "../src/b20/telemetry.js";

async function main() {
  const { viem } = await hre.network.create("baseSepolia");
  const [deployer] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();

  const deployerEth = await publicClient.getBalance({ address: deployer.account.address });
  if (deployerEth === 0n) {
    throw new Error(`Deployer ${deployer.account.address} has 0 Base Sepolia ETH`);
  }

  const agentKey = process.env.AGENT_PRIVATE_KEY?.trim();
  const agentAddress: Address = agentKey
    ? privateKeyToAccount(agentKey as `0x${string}`).address
    : deployer.account.address;

  if (agentAddress.toLowerCase() !== deployer.account.address.toLowerCase()) {
    const agentEth = await publicClient.getBalance({ address: agentAddress });
    if (agentEth < parseEther("0.002")) {
      if (deployerEth >= parseEther("0.01")) {
        console.log(`Funding Agent EOA ${agentAddress} with 0.005 ETH for Base Sepolia gas...`);
        const fundHash = await deployer.sendTransaction({
          to: agentAddress,
          value: parseEther("0.005"),
        });
        const fundReceipt = await publicClient.waitForTransactionReceipt({ hash: fundHash });
        if (fundReceipt.status !== "success") {
          throw new Error(`Agent gas funding reverted: ${fundHash}`);
        }
      } else {
        console.warn(`WARNING: Agent EOA ${agentAddress} has low Base Sepolia ETH (${agentEth}).`);
      }
    }
  }

  const payerKey = process.env.DEMO_PAYER_PRIVATE_KEY?.trim();
  const demoPayerAddress: Address = payerKey
    ? privateKeyToAccount(payerKey as `0x${string}`).address
    : deployer.account.address;

  // Read live Base Mainnet Chainlink NAV + B20 uiMultiplier for NVDAc, SNDKc (8x split), and TSLAc
  const universe = await fetchAllB20Telemetry();
  const byTicker = new Map(universe.map((a) => [a.ticker, a]));
  const nvdaLive = byTicker.get("NVDAc");
  const sndkLive = byTicker.get("SNDKc");
  const tslaLive = byTicker.get("TSLAc");
  if (!nvdaLive || !sndkLive || !tslaLive) {
    throw new Error("Failed to read NVDAc/SNDKc/TSLAc live Base Mainnet telemetry");
  }

  const policyId = 1n;
  const reserveFloor = parseUnits("10", 6); // 10 USDC reserve floor for live demos
  const maxLtvBps = 3000n; // 30%
  const repaymentBps = 5000n; // 50%
  const maxOracleDelay = 86_400n; // 24h Chainlink equity heartbeat
  const maxSlippageBps = 100n; // 1.00% oracle-anchored slippage ceiling
  const venueSpreadBps = 15n; // 0.15% RFQ venue half-spread

  console.log("Deploying Spillway v2 multi-asset contracts to Base Sepolia from:", deployer.account.address);

  const usdc = await viem.deployContract("MockUSDC");
  const registry = await viem.deployContract("PolicyRegistryMock");
  const waitTx = async (hash: `0x${string}`, label: string) => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      throw new Error(`${label} reverted: ${hash}`);
    }
  };

  await waitTx(await registry.write.createPolicy([policyId]), "PolicyRegistry.createPolicy");

  // Deploy 3 B20SpecTokens mirroring live Base Mainnet multipliers
  const nvda = await viem.deployContract("B20SpecToken", [
    "NVIDIA Tokenized Stock",
    "NVDAc",
    registry.address,
    policyId,
  ]);
  const sndk = await viem.deployContract("B20SpecToken", [
    "SanDisk Tokenized Stock",
    "SNDKc",
    registry.address,
    policyId,
  ]);
  const tsla = await viem.deployContract("B20SpecToken", [
    "Tesla Tokenized Stock",
    "TSLAc",
    registry.address,
    policyId,
  ]);

  if (BigInt(nvdaLive.multiplierWad) !== 10n ** 18n) {
    await waitTx(
      await nvda.write.updateUIMultiplier([
        BigInt(nvdaLive.multiplierWad),
        1n,
        "Base Mainnet NVDAc Multiplier Mirror",
        "https://base.org",
      ]),
      "NVDAc.updateUIMultiplier",
    );
  }
  if (BigInt(sndkLive.multiplierWad) !== 10n ** 18n) {
    await waitTx(
      await sndk.write.updateUIMultiplier([
        BigInt(sndkLive.multiplierWad),
        1n,
        "Base Mainnet SNDKc 8:1 Split Multiplier Mirror",
        "https://base.org",
      ]),
      "SNDKc.updateUIMultiplier",
    );
  }

  // Deploy 3 Chainlink AggregatorV3 NAV feeds anchored to live Base Mainnet raw-token NAV (8 decimals)
  const nvdaFeed = await viem.deployContract("ChainlinkNavFeedMock", [
    "Coinbase NVDA / USD NAV (Sepolia Mirror)",
    parseUnits(nvdaLive.tokenNavUsd, 8),
    deployer.account.address,
  ]);
  const sndkFeed = await viem.deployContract("ChainlinkNavFeedMock", [
    "Coinbase SNDK / USD NAV (Sepolia Mirror)",
    parseUnits(sndkLive.tokenNavUsd, 8),
    deployer.account.address,
  ]);
  const tslaFeed = await viem.deployContract("ChainlinkNavFeedMock", [
    "Coinbase TSLA / USD NAV (Sepolia Mirror)",
    parseUnits(tslaLive.tokenNavUsd, 8),
    deployer.account.address,
  ]);

  // Deploy pluggable RfqLiquidityVenue (15 bps half-spread, 24h oracle staleness guard)
  const venue = await viem.deployContract("RfqLiquidityVenue", [
    usdc.address,
    venueSpreadBps,
    maxOracleDelay,
  ]);
  await waitTx(await venue.write.setAssetOracle([nvda.address, nvdaFeed.address]), "venue.setNVDA");
  await waitTx(await venue.write.setAssetOracle([sndk.address, sndkFeed.address]), "venue.setSNDK");
  await waitTx(await venue.write.setAssetOracle([tsla.address, tslaFeed.address]), "venue.setTSLA");

  // Deploy SpillwayTreasury with primary NVDAc and register SNDKc + TSLAc
  const treasury = await viem.deployContract("SpillwayTreasury", [
    usdc.address,
    nvda.address,
    nvdaFeed.address,
    venue.address,
    registry.address,
    policyId,
    agentAddress,
    deployer.account.address,
    reserveFloor,
    maxLtvBps,
    repaymentBps,
    maxOracleDelay,
    maxSlippageBps,
  ]);

  await waitTx(
    await treasury.write.registerAsset([sndk.address, sndkFeed.address]),
    "treasury.registerSNDK",
  );
  await waitTx(
    await treasury.write.registerAsset([tsla.address, tslaFeed.address]),
    "treasury.registerTSLA",
  );

  // Seed venue inventory, credit facility liquidity, and generous demo payer USDC sequentially
  const seedCalls: Array<{ label: string; send: () => Promise<`0x${string}`> }> = [
    { label: "mint USDC deployer", send: () => usdc.write.mint([deployer.account.address, parseUnits("500000", 6)]) },
    { label: "mint USDC venue", send: () => usdc.write.mint([venue.address, parseUnits("500000", 6)]) },
    { label: "mint USDC demoPayer", send: () => usdc.write.mint([demoPayerAddress, parseUnits("1000000", 6)]) },
    { label: "mint NVDAc venue", send: () => nvda.write.mint([venue.address, parseUnits("5000", 8)]) },
    { label: "mint SNDKc venue", send: () => sndk.write.mint([venue.address, parseUnits("5000", 8)]) },
    { label: "mint TSLAc venue", send: () => tsla.write.mint([venue.address, parseUnits("5000", 8)]) },
    { label: "approve USDC credit desk", send: () => usdc.write.approve([treasury.address, parseUnits("500000", 6)]) },
  ];

  for (const step of seedCalls) {
    await waitTx(await step.send(), step.label);
  }

  const { builderCode } = await resolveAgentBuilderCode(agentAddress);

  console.log("\n=== DEPLOYMENT COMPLETE (NO SECRETS PRINTED) ===");
  console.log(`CHAIN_ID=84532`);
  console.log(`TREASURY_ADDRESS=${treasury.address}`);
  console.log(`USDC_ADDRESS=${usdc.address}`);
  console.log(`B20_ADDRESS=${nvda.address}`);
  console.log(`B20_SNDK_ADDRESS=${sndk.address}`);
  console.log(`B20_TSLA_ADDRESS=${tsla.address}`);
  console.log(`NAV_ORACLE_ADDRESS=${nvdaFeed.address}`);
  console.log(`SNDK_ORACLE_ADDRESS=${sndkFeed.address}`);
  console.log(`TSLA_ORACLE_ADDRESS=${tslaFeed.address}`);
  console.log(`VENUE_ADDRESS=${venue.address}`);
  console.log(`POLICY_REGISTRY_ADDRESS=${registry.address}`);
  console.log(`BASE_REFERENCE_PRICE_USDC=${nvdaLive.impliedSharePriceUsdc6}`);
  console.log(`BASE_BUILDER_CODE=${builderCode}`);
  console.log(`INTEL_PRICE_USDC=100000`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
