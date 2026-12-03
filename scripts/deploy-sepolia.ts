import hre from "hardhat";
import { parseEther, parseUnits, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { resolveAgentBuilderCode } from "../src/agent/builderCode.js";
import { fetchTickerTelemetry } from "../src/b20/telemetry.js";

async function main() {
  const { viem } = await hre.network.connect("baseSepolia");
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

  // Anchor initial NVDAc reference price from live Base Mainnet Chainlink NAV feed
  const liveNvda = await fetchTickerTelemetry("NVDAc");
  const initialPriceUsdc6 = BigInt(liveNvda.impliedSharePriceUsdc6);

  const policyId = 1n;
  const reserveFloor = parseUnits("10", 6); // 10 USDC reserve floor for fast live demos
  const maxLtvBps = 3000n; // 30%
  const repaymentBps = 5000n; // 50%

  console.log("Deploying Spillway contracts to Base Sepolia from:", deployer.account.address);
  console.log("Live Base Mainnet NVDAc implied share price (USDC6):", initialPriceUsdc6.toString());

  const usdc = await viem.deployContract("MockUSDC");
  const registry = await viem.deployContract("PolicyRegistryMock");
  const createTx = await registry.write.createPolicy([policyId]);
  const createReceipt = await publicClient.waitForTransactionReceipt({ hash: createTx });
  if (createReceipt.status !== "success") {
    throw new Error(`PolicyRegistry.createPolicy reverted: ${createTx}`);
  }

  const b20 = await viem.deployContract("B20SpecToken", [
    "NVIDIA Tokenized Stock",
    "NVDAc",
    registry.address,
    policyId,
  ]);
  const treasury = await viem.deployContract("SpillwayTreasury", [
    usdc.address,
    b20.address,
    registry.address,
    policyId,
    agentAddress,
    deployer.account.address,
    reserveFloor,
    maxLtvBps,
    repaymentBps,
    initialPriceUsdc6,
  ]);

  // Sequential seeding & approvals to prevent EOA nonce collisions on Base Sepolia RPC
  const seedCalls: Array<() => Promise<`0x${string}`>> = [
    () => usdc.write.mint([deployer.account.address, parseUnits("100000", 6)]),
    () => usdc.write.mint([demoPayerAddress, parseUnits("10000", 6)]),
    () => b20.write.mint([deployer.account.address, parseUnits("1000", 8)]),
    () => usdc.write.approve([treasury.address, parseUnits("100000", 6)]),
    () => b20.write.approve([treasury.address, parseUnits("1000", 8)]),
  ];

  for (const send of seedCalls) {
    const hash = await send();
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      throw new Error(`Seed transaction reverted: ${hash}`);
    }
  }

  const { builderCode } = await resolveAgentBuilderCode(agentAddress);

  console.log("\n=== DEPLOYMENT COMPLETE (NO SECRETS PRINTED) ===");
  console.log(`CHAIN_ID=84532`);
  console.log(`TREASURY_ADDRESS=${treasury.address}`);
  console.log(`USDC_ADDRESS=${usdc.address}`);
  console.log(`B20_ADDRESS=${b20.address}`);
  console.log(`POLICY_REGISTRY_ADDRESS=${registry.address}`);
  console.log(`BASE_REFERENCE_PRICE_USDC=${initialPriceUsdc6.toString()}`);
  console.log(`BASE_BUILDER_CODE=${builderCode}`);
  console.log(`INTEL_PRICE_USDC=5000000`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
