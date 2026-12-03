import { NON_US_DISCLOSURE } from "../src/compliance/gate.js";

export async function GET() {
  return Response.json({
    service: "spillway",
    status: "ok",
    network: {
      telemetryChainId: 8453,
      executionChainId: Number(process.env.CHAIN_ID || "84532"),
    },
    configured: Boolean(
      process.env.TREASURY_ADDRESS &&
        process.env.USDC_ADDRESS &&
        process.env.B20_ADDRESS &&
        process.env.AGENT_PRIVATE_KEY,
    ),
    complianceNotice: NON_US_DISCLOSURE,
  });
}
