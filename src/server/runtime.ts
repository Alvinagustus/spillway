import {
  createPublicClient,
  createWalletClient,
  http,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { resolveAgentBuilderCode, type AgentAttribution } from "../agent/builderCode.js";
import { SpillwayAgentController } from "../agent/controller.js";
import { BASE_SEPOLIA_RPC } from "../b20/registry.js";
import type { IntelServiceContext } from "../x402/intelService.js";

export interface SpillwayRuntime {
  chainId: number;
  rpcUrl: string;
  treasuryAddress: Address;
  usdcAddress: Address;
  b20Address: Address;
  navOracleAddress: Address | null;
  venueAddress: Address | null;
  intelPriceUsdcAtomic: string;
  publicClient: PublicClient;
  agent: SpillwayAgentController;
  facilitatorWallet: WalletClient;
  ownerWallet: WalletClient | null;
  demoPayerAccount: ReturnType<typeof privateKeyToAccount> | null;
  demoVendorAddress: Address;
  intelContext: IntelServiceContext;
}

const builderCodeCache = new Map<string, AgentAttribution>();

function readAddress(name: string): Address | undefined {
  const val = process.env[name]?.trim();
  return val && val.startsWith("0x") ? (val as Address) : undefined;
}

function readPrivateKey(name: string): Hex | undefined {
  const val = process.env[name]?.trim();
  return val && val.startsWith("0x") ? (val as Hex) : undefined;
}

export async function loadSpillwayRuntime(): Promise<SpillwayRuntime> {
  const rpcUrl = process.env.BASE_SEPOLIA_RPC_URL?.trim() || BASE_SEPOLIA_RPC;
  const chainId = Number(process.env.CHAIN_ID || "84532");
  const treasuryAddress = readAddress("TREASURY_ADDRESS");
  const usdcAddress = readAddress("USDC_ADDRESS");
  const b20Address = readAddress("B20_ADDRESS");
  const navOracleAddress = readAddress("NAV_ORACLE_ADDRESS") ?? null;
  const venueAddress = readAddress("VENUE_ADDRESS") ?? null;
  const agentKey = readPrivateKey("AGENT_PRIVATE_KEY");
  const facilitatorKey = readPrivateKey("FACILITATOR_PRIVATE_KEY") ?? agentKey;
  const ownerKey = readPrivateKey("DEPLOYER_PRIVATE_KEY");
  const payerKey = readPrivateKey("DEMO_PAYER_PRIVATE_KEY");

  const missing: string[] = [];
  if (!treasuryAddress) missing.push("TREASURY_ADDRESS");
  if (!usdcAddress) missing.push("USDC_ADDRESS");
  if (!b20Address) missing.push("B20_ADDRESS");
  if (!agentKey) missing.push("AGENT_PRIVATE_KEY");

  if (missing.length > 0) {
    throw new Error(`Missing required deployment env vars: ${missing.join(", ")}`);
  }

  const publicClient = createPublicClient({
    chain: baseSepolia,
    transport: http(rpcUrl, { timeout: 20_000 }),
  }) as PublicClient;

  const agentAccount = privateKeyToAccount(agentKey!);
  const facilitatorAccount = privateKeyToAccount(facilitatorKey!);

  const agentWallet = createWalletClient({
    account: agentAccount,
    chain: baseSepolia,
    transport: http(rpcUrl, { timeout: 20_000 }),
  });
  const facilitatorWallet = createWalletClient({
    account: facilitatorAccount,
    chain: baseSepolia,
    transport: http(rpcUrl, { timeout: 20_000 }),
  });
  const ownerWallet = ownerKey
    ? createWalletClient({
        account: privateKeyToAccount(ownerKey),
        chain: baseSepolia,
        transport: http(rpcUrl, { timeout: 20_000 }),
      })
    : null;

  const addrKey = agentAccount.address.toLowerCase();
  let attribution = builderCodeCache.get(addrKey);
  if (!attribution) {
    attribution = await resolveAgentBuilderCode(agentAccount.address);
    builderCodeCache.set(addrKey, attribution);
  }

  const agent = new SpillwayAgentController({
    publicClient,
    agentWallet,
    treasuryAddress: treasuryAddress!,
    usdcAddress: usdcAddress!,
    b20Address: b20Address!,
    builderCode: attribution.builderCode,
    dataSuffix: attribution.dataSuffix,
  });

  const intelPriceUsdcAtomic = process.env.INTEL_PRICE_USDC?.trim() || "100000"; // 0.10 USDC
  // Route operating expenses to explicit billing address, falling back to operator/owner wallet
  const demoVendorAddress =
    readAddress("DEMO_VENDOR_ADDRESS") ??
    ownerWallet?.account?.address ??
    ("0x000000000000000000000000000000000000dEaD" as Address);

  return {
    chainId,
    rpcUrl,
    treasuryAddress: treasuryAddress!,
    usdcAddress: usdcAddress!,
    b20Address: b20Address!,
    navOracleAddress,
    venueAddress,
    intelPriceUsdcAtomic,
    publicClient,
    agent,
    facilitatorWallet,
    ownerWallet,
    demoPayerAccount: payerKey ? privateKeyToAccount(payerKey) : null,
    demoVendorAddress,
    intelContext: {
      chainId,
      usdcAddress: usdcAddress!,
      treasuryAddress: treasuryAddress!,
      priceUsdcAtomic: intelPriceUsdcAtomic,
      publicClient,
      facilitatorWallet,
      agent,
    },
  };
}
