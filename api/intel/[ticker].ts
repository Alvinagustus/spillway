import { metric } from "@vercel/functions";
import { enforceNonUsExecution } from "../../src/compliance/gate.js";
import { loadSpillwayRuntime } from "../../src/server/runtime.js";
import { handlePaidIntelRequest } from "../../src/x402/intelService.js";

export async function GET(request: Request) {
  const startedAt = performance.now();
  let outcome = "success";

  const blocked = enforceNonUsExecution(request);
  if (blocked) {
    metric("x402.intel.request", 1, { outcome: "blocked_jurisdiction" });
    return blocked;
  }

  try {
    const pathname = new URL(request.url).pathname;
    const segments = pathname.split("/").filter(Boolean);
    const ticker = segments[segments.length - 1] || "NVDAc";

    const runtime = await loadSpillwayRuntime();
    const res = await handlePaidIntelRequest(request, ticker, runtime.intelContext);
    if (res.status === 402) outcome = "payment_required";
    else if (res.status >= 400) outcome = "client_error";
    return res;
  } catch (err) {
    outcome = "error";
    console.error("x402 intel route failed:", err);
    return Response.json(
      {
        error: "x402 intelligence endpoint not configured",
        detail: err instanceof Error ? err.message : String(err),
      },
      { status: 503 },
    );
  } finally {
    metric("x402.intel.request", 1, { outcome });
    metric("x402.intel.duration_ms", performance.now() - startedAt, { outcome });
  }
}
