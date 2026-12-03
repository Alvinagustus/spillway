import { useState } from "react";
import type { B20AssetTelemetry } from "../types.js";

interface AgentControlDeskProps {
  assets: B20AssetTelemetry[];
  selectedTicker: string;
  onSelectTicker: (ticker: string) => void;
  busyAction: string | null;
  onRunAction: (action: string, extra?: Record<string, string>) => Promise<void>;
  lastIntelJson: string | null;
  lastNegativeProof: { errorName: string; rawMessage: string } | null;
}

export function AgentControlDesk({
  assets,
  selectedTicker,
  onSelectTicker,
  busyAction,
  onRunAction,
  lastIntelJson,
  lastNegativeProof,
}: AgentControlDeskProps) {
  const [copied, setCopied] = useState(false);
  const origin = typeof window !== "undefined" ? window.location.origin : "https://spillway.vercel.app";
  const curlCmd = `curl -i ${origin}/api/intel/${selectedTicker}`;

  async function copyCurl() {
    await navigator.clipboard.writeText(curlCmd);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <section className="panel" aria-labelledby="desk-heading">
      <div className="panel-header">
        <h2 id="desk-heading" className="panel-title">
          x402 &amp; Treasury Control Desk
        </h2>
        <span className="panel-meta">Base Sepolia Execution</span>
      </div>

      <div className="field-group">
        <label className="field-label" htmlFor="ticker-select">
          Target Intelligence Asset (Base Mainnet Live Data)
        </label>
        <select
          id="ticker-select"
          className="select-input"
          value={selectedTicker}
          onChange={(e) => onSelectTicker(e.target.value)}
        >
          {(assets.length > 0 ? assets : [{ ticker: "NVDAc", company: "NVIDIA" }]).map((a) => (
            <option key={a.ticker} value={a.ticker}>
              {a.ticker} — {a.company}
            </option>
          ))}
        </select>
      </div>

      <div className="btn-grid">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busyAction !== null}
          onClick={() => onRunAction("buy_intel_x402", { ticker: selectedTicker })}
        >
          {busyAction === "buy_intel_x402"
            ? "Settling EIP-3009 x402…"
            : `Buy ${selectedTicker} Intel via x402 (5 USDC)`}
        </button>

        <div className="btn-row">
          <button
            type="button"
            className="btn"
            disabled={busyAction !== null}
            onClick={() => onRunAction("spend_operating_cost", { amountUsdc: "5" })}
          >
            {busyAction === "spend_operating_cost" ? "Paying…" : "Pay Server Cost (5 USDC)"}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busyAction !== null}
            onClick={() => onRunAction("draw_working_capital")}
          >
            {busyAction === "draw_working_capital" ? "Drawing…" : "Draw Working Capital"}
          </button>
        </div>

        <div className="btn-row">
          <button
            type="button"
            className="btn btn-danger"
            disabled={busyAction !== null}
            onClick={() => onRunAction("crash_collateral_price")}
          >
            {busyAction === "crash_collateral_price" ? "Updating…" : "Crash Collateral -40%"}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busyAction !== null}
            onClick={() => onRunAction("restore_collateral_price")}
          >
            {busyAction === "restore_collateral_price" ? "Restoring…" : "Restore Base Price"}
          </button>
        </div>

        <button
          type="button"
          className="btn btn-danger"
          disabled={busyAction !== null}
          onClick={() => onRunAction("simulate_illegal_reserve_spend", { amountUsdc: "10" })}
        >
          {busyAction === "simulate_illegal_reserve_spend"
            ? "Simulating Revert…"
            : "Negative Proof: Attempt Illegal Reserve Spend"}
        </button>
      </div>

      {lastNegativeProof && (
        <div className="notice-bar notice-danger" style={{ marginTop: 14, marginBottom: 0 }}>
          <strong>Onchain Revert Verified:</strong> <code>{lastNegativeProof.errorName}</code>
          <div className="num" style={{ fontSize: 11, marginTop: 4 }}>
            {lastNegativeProof.rawMessage}
          </div>
        </div>
      )}

      {lastIntelJson && (
        <div style={{ marginTop: 14 }}>
          <div className="field-label" style={{ marginBottom: 6 }}>
            Latest Paid x402 Intelligence Payload
          </div>
          <pre className="code-block" style={{ maxHeight: 220 }}>
            {lastIntelJson}
          </pre>
        </div>
      )}

      <div style={{ marginTop: 16 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 6,
          }}
        >
          <span className="field-label">External Agent x402 Probe</span>
          <button type="button" className="btn" style={{ padding: "3px 8px" }} onClick={copyCurl}>
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
        <pre className="code-block">{curlCmd}</pre>
      </div>
    </section>
  );
}
