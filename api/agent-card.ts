import { B20_MAINNET_ASSETS } from "../src/b20/registry.js";
import { NON_US_DISCLOSURE } from "../src/compliance/gate.js";

export async function GET(request: Request) {
  const origin = new URL(request.url).origin;
  return Response.json(
    {
      schema: "a2a-agent-card/v1",
      name: "Spillway B20 Intel Agent",
      description:
        "Autonomous B20 tokenized-stock & Chainlink NAV telemetry agent on Base. Revenue fills an onchain operating reserve first; overflow purchases B20 stock collateral.",
      protocol: "x402/v2",
      attribution: "ERC-8021",
      builderCode: process.env.BASE_BUILDER_CODE?.trim() || "bc_spillway",
      chainId: Number(process.env.CHAIN_ID || "84532"),
      telemetryChainId: 8453,
      treasuryAddress: process.env.TREASURY_ADDRESS?.trim() || null,
      priceUsdcAtomic: process.env.INTEL_PRICE_USDC?.trim() || "5000000",
      supportedTickers: B20_MAINNET_ASSETS.map((a) => a.ticker),
      endpoints: {
        paidIntel: `${origin}/api/intel/{ticker}`,
        freeTelemetry: `${origin}/api/telemetry`,
        treasuryHealth: `${origin}/api/treasury`,
      },
      complianceNotice: NON_US_DISCLOSURE,
    },
    {
      headers: {
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
      },
    },
  );
}
