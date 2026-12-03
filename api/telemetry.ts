import { metric } from "@vercel/functions";
import { fetchAllB20Telemetry } from "../src/b20/telemetry.js";
import { NON_US_DISCLOSURE } from "../src/compliance/gate.js";

export async function GET() {
  const startedAt = performance.now();
  let outcome = "success";

  try {
    const assets = await fetchAllB20Telemetry();
    return Response.json(
      {
        chainId: 8453,
        count: assets.length,
        assets,
        complianceNotice: NON_US_DISCLOSURE,
      },
      { headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=30" } },
    );
  } catch (err) {
    outcome = "error";
    console.error("Failed to fetch Base Mainnet B20 telemetry:", err);
    return Response.json(
      {
        error: "Failed to read Base Mainnet B20 telemetry",
        detail: err instanceof Error ? err.message : String(err),
      },
      { status: 502 },
    );
  } finally {
    metric("b20.telemetry.fetch", 1, { outcome });
    metric("b20.telemetry.duration_ms", performance.now() - startedAt, { outcome });
  }
}
