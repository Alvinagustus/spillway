import { metric } from "@vercel/functions";
import { enforceNonUsExecution } from "../../src/compliance/gate.js";
import { loadSpillwayRuntime } from "../../src/server/runtime.js";
import { sanitizePublicError } from "../../src/server/sanitizeError.js";
import { handlePaidIntelRequest } from "../../src/x402/intelService.js";

export function extractTickerFromRequest(request: Request): string {
  const url = new URL(request.url);
  const queryTicker = url.searchParams.get("ticker")?.trim();
  if (queryTicker) return queryTicker;

  const segments = url.pathname.split("/").filter(Boolean);
  const rawLast = segments[segments.length - 1];
  if (!rawLast) return "NVDAc";
  let last = rawLast;
  try {
    last = decodeURIComponent(rawLast);
  } catch {
    return rawLast;
  }
  if (last === "[ticker]" || last === "intel") {
    return "NVDAc";
  }
  return last;
}

export async function GET(request: Request) {
  const startedAt = performance.now();
  let outcome = "success";

  const chainId = Number(process.env.CHAIN_ID || "84532");
  const blocked = enforceNonUsExecution(request, chainId);
  if (blocked) {
    metric("x402.intel.request", 1, { outcome: "blocked_jurisdiction" });
    return blocked;
  }

  try {
    const ticker = extractTickerFromRequest(request);
    const runtime = await loadSpillwayRuntime();
    const res = await handlePaidIntelRequest(request, ticker, runtime.intelContext);
    if (res.status === 402) outcome = "payment_required";
    else if (res.status >= 500) outcome = "upstream_error";
    else if (res.status >= 400) outcome = "client_error";
    return res;
  } catch (err) {
    outcome = "error";
    console.error("x402 intel route failed:", err);
    return Response.json(
      {
        error: "x402 intelligence endpoint not configured",
        detail: sanitizePublicError(err),
      },
      { status: 503 },
    );
  } finally {
    metric("x402.intel.request", 1, { outcome });
    metric("x402.intel.duration_ms", performance.now() - startedAt, { outcome });
  }
}
