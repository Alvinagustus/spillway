import { useState } from "react";
import type { B20AssetTelemetry } from "../types.js";

interface AgentControlDeskProps {
  assets: B20AssetTelemetry[];
  selectedTicker: string;
  onSelectTicker: (ticker: string) => void;
  busyAction: string | null;
  onRunAction: (action: string, extra?: Record<string, string>) => Promise<void>;
  lastIntelJson: string | null;
  lastNegativeProof: { reverted: boolean; errorName: string; rawMessage: string } | null;
  usdcAddress: string;
  lastFaucetClaim: {
    recipient: string;
    amountUsdc: string;
    newBalanceUsdc: string;
    txHash: string;
    usdcAddress: string;
  } | null;
}

export function AgentControlDesk({
  assets,
  selectedTicker,
  onSelectTicker,
  busyAction,
  onRunAction,
  lastIntelJson,
  lastNegativeProof,
  usdcAddress,
  lastFaucetClaim,
}: AgentControlDeskProps) {
  const [copied, setCopied] = useState(false);
  const [faucetAddress, setFaucetAddress] = useState("");
  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://spillway-base.vercel.app";
  const curlCmd = `curl -i ${origin}/api/intel/${selectedTicker}`;

  async function copyCurl() {
    await navigator.clipboard.writeText(curlCmd);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <section className="control-ticket" aria-labelledby="desk-heading">
      <div className="ticket-head">
        <h3 id="desk-heading" className="ticket-title">
          x402 Control Ticket
        </h3>
        <span className="ticket-meta num">Base Sepolia</span>
      </div>

      <div className="field-group">
        <label className="field-label" htmlFor="ticker-select">
          Target Intelligence Asset (Base Mainnet Live Data)
        </label>
        <select
          id="ticker-select"
          className="select-underline"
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

      <div className="btn-stack">
        <button
          type="button"
          className="btn-ticket btn-ticket-primary"
          disabled={busyAction !== null}
          onClick={() => onRunAction("buy_intel_x402", { ticker: selectedTicker })}
        >
          {busyAction === "buy_intel_x402"
            ? "Settling EIP-3009 x402…"
            : `Buy ${selectedTicker} Intel via x402 (0.10 USDC)`}
        </button>

        <div className="btn-pair">
          <button
            type="button"
            className="btn-ticket"
            disabled={busyAction !== null}
            onClick={() => onRunAction("spend_operating_cost", { amountUsdc: "0.25" })}
          >
            {busyAction === "spend_operating_cost" ? "Paying…" : "Pay Server Cost (0.25 USDC)"}
          </button>
          <button
            type="button"
            className="btn-ticket"
            disabled={busyAction !== null}
            onClick={() => onRunAction("draw_working_capital")}
          >
            {busyAction === "draw_working_capital" ? "Drawing…" : "Draw Working Capital"}
          </button>
        </div>

        <div className="btn-pair">
          <button
            type="button"
            className="btn-ticket btn-ticket-danger"
            disabled={busyAction !== null}
            onClick={() => onRunAction("crash_collateral_price")}
          >
            {busyAction === "crash_collateral_price" ? "Updating…" : "Crash Collateral -40%"}
          </button>
          <button
            type="button"
            className="btn-ticket"
            disabled={busyAction !== null}
            onClick={() => onRunAction("reset_demo_state")}
          >
            {busyAction === "reset_demo_state" ? "Syncing…" : "Reset / Sync Live Oracle"}
          </button>
        </div>

        <button
          type="button"
          className="btn-ticket btn-ticket-danger"
          disabled={busyAction !== null}
          onClick={() => onRunAction("simulate_illegal_reserve_spend", { amountUsdc: "10" })}
        >
          {busyAction === "simulate_illegal_reserve_spend"
            ? "Simulating Revert…"
            : "Negative Proof: Attempt Illegal Reserve Spend"}
        </button>
      </div>

      {lastNegativeProof && (
        <div className="ticket-proof">
          <strong>
            {lastNegativeProof.reverted
              ? "Onchain Revert Verified:"
              : "Simulation Result (No Revert):"}
          </strong>{" "}
          <code>{lastNegativeProof.errorName}</code>
          <div className="num" style={{ fontSize: 11, marginTop: 4 }}>
            {lastNegativeProof.rawMessage}
          </div>
        </div>
      )}

      {lastIntelJson && (
        <div style={{ marginTop: 16 }}>
          <div className="field-label">Buyer Intelligence Payload (Received via x402)</div>
          <pre className="ticket-code" style={{ maxHeight: 200 }}>
            {lastIntelJson}
          </pre>
        </div>
      )}

      <div style={{ marginTop: 18 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 6,
          }}
        >
          <span className="field-label" style={{ marginBottom: 0 }}>
            External Agent x402 Probe
          </span>
          <button
            type="button"
            className="btn-ticket"
            style={{ padding: "4px 10px", fontSize: 11 }}
            onClick={copyCurl}
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
        <pre className="ticket-code">{curlCmd}</pre>
      </div>

      <div
        style={{
          marginTop: 18,
          paddingTop: 16,
          borderTop: "1px solid var(--border, #e2e8f0)",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 6,
          }}
        >
          <label className="field-label" htmlFor="faucet-address" style={{ marginBottom: 0 }}>
            Testnet MockUSDC Faucet (10 USDC · Gasless)
          </label>
          <a
            className="link-blue num"
            style={{ fontSize: 11 }}
            href={`https://sepolia.basescan.org/address/${usdcAddress}#writeContract`}
            target="_blank"
            rel="noreferrer"
          >
            claimFaucet() ↗
          </a>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input
            id="faucet-address"
            type="text"
            className="select-underline num"
            style={{ flex: 1, fontSize: 12 }}
            placeholder="0x… Base Sepolia wallet for x402 test"
            value={faucetAddress}
            onChange={(e) => setFaucetAddress(e.target.value)}
          />
          <button
            type="button"
            className="btn-ticket"
            style={{ whiteSpace: "nowrap", padding: "8px 12px", fontSize: 12 }}
            disabled={busyAction !== null || faucetAddress.trim().length < 42}
            onClick={() =>
              onRunAction("claim_testnet_faucet", { recipient: faucetAddress.trim() })
            }
          >
            {busyAction === "claim_testnet_faucet" ? "Minting…" : "Claim 10 USDC"}
          </button>
        </div>
        {lastFaucetClaim && (
          <div className="num" style={{ fontSize: 11, marginTop: 8, color: "var(--muted)" }}>
            Sent <strong>{lastFaucetClaim.amountUsdc} MockUSDC</strong> (bal:{" "}
            {lastFaucetClaim.newBalanceUsdc} USDC) ·{" "}
            <a
              className="link-blue"
              href={`https://sepolia.basescan.org/tx/${lastFaucetClaim.txHash}`}
              target="_blank"
              rel="noreferrer"
            >
              {lastFaucetClaim.txHash.slice(0, 10)}…{lastFaucetClaim.txHash.slice(-6)} ↗
            </a>
          </div>
        )}
      </div>
    </section>
  );
}
