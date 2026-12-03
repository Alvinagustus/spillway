import { useCallback, useEffect, useState } from "react";
import { AgentControlDesk } from "./components/AgentControlDesk.js";
import { B20MarketTable } from "./components/B20MarketTable.js";
import { DecisionTraceLog } from "./components/DecisionTraceLog.js";
import { TreasuryWaterfall } from "./components/TreasuryWaterfall.js";
import type { B20AssetTelemetry, TraceEntry, TreasuryApiResponse } from "./types.js";

export function App() {
  const [assets, setAssets] = useState<B20AssetTelemetry[]>([]);
  const [treasury, setTreasury] = useState<TreasuryApiResponse | null>(null);
  const [treasuryErr, setTreasuryErr] = useState<string | null>(null);
  const [telemetryLoading, setTelemetryLoading] = useState(true);
  const [selectedTicker, setSelectedTicker] = useState("NVDAc");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastIntelJson, setLastIntelJson] = useState<string | null>(null);
  const [lastNegativeProof, setLastNegativeProof] = useState<{
    errorName: string;
    rawMessage: string;
  } | null>(null);
  const [traces, setTraces] = useState<TraceEntry[]>([]);

  const pushTrace = useCallback(
    (entry: Omit<TraceEntry, "id" | "timestamp">) => {
      setTraces((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
          timestamp: new Date().toLocaleTimeString(),
          ...entry,
        },
        ...prev.slice(0, 14),
      ]);
    },
    [],
  );

  const refreshAll = useCallback(async () => {
    setTelemetryLoading(true);
    try {
      const [telRes, trRes] = await Promise.all([fetch("/api/telemetry"), fetch("/api/treasury")]);
      if (telRes.ok) {
        const telJson = (await telRes.json()) as { assets?: B20AssetTelemetry[] };
        if (telJson.assets) setAssets(telJson.assets);
      }
      if (trRes.ok) {
        setTreasury((await trRes.json()) as TreasuryApiResponse);
        setTreasuryErr(null);
      } else {
        const errBody = (await trRes.json().catch(() => ({}))) as { detail?: string; error?: string };
        setTreasuryErr(errBody.detail || errBody.error || `HTTP ${trRes.status}`);
      }
    } catch (err) {
      setTreasuryErr(err instanceof Error ? err.message : String(err));
    } finally {
      setTelemetryLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const handleRunAction = useCallback(
    async (action: string, extra?: Record<string, string>) => {
      setBusyAction(action);
      setActionError(null);
      try {
        const res = await fetch("/api/demo/action", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action, ...(extra ?? {}) }),
        });
        const data = await res.json();

        if (!res.ok) {
          const msg = data.error || data.detail || `HTTP ${res.status}`;
          setActionError(msg);
          pushTrace({ phase: "VERIFY", summary: `${action} rejected: ${msg}` });
          await refreshAll();
          return;
        }

        if (action === "buy_intel_x402" && data.result) {
          setLastIntelJson(JSON.stringify(data.result, null, 2));
          const cycle = data.result.agentCycle;
          pushTrace({
            phase: "EXECUTE",
            summary: `x402 settled for ${data.result.ticker}; ${cycle?.actions?.length ?? 0} treasury action(s) executed.`,
            txHash: data.result.settlement?.transaction,
          });
          if (Array.isArray(cycle?.actions)) {
            for (const act of cycle.actions) {
              pushTrace({
                phase: "VERIFY",
                summary: `${act.action}: ${act.amount}`,
                txHash: act.txHash,
                memo: act.memo,
              });
            }
          }
        } else if (action === "simulate_illegal_reserve_spend" && data.proof) {
          setLastNegativeProof(data.proof);
          pushTrace({
            phase: "REVERT_PROOF",
            summary: `Onchain guard reverted illegal reserve spend with ${data.proof.errorName}.`,
          });
        } else if (data.record) {
          pushTrace({
            phase: "EXECUTE",
            summary: `${data.record.action}: ${data.record.amount}`,
            txHash: data.record.txHash,
            memo: data.record.memo,
          });
        } else if (data.txHash) {
          pushTrace({
            phase: "OBSERVE",
            summary: `${action} updated reference price to $${data.health?.referencePriceUsdc ?? "?"}`,
            txHash: data.txHash,
          });
        }

        await refreshAll();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyAction(null);
      }
    },
    [pushTrace, refreshAll],
  );

  return (
    <div className="page-shell">
      <header className="topbar">
        <div>
          <h1 className="brand-title">Spillway</h1>
          <p className="brand-subtitle">
            x402 revenue fills the operating reserve first. Only the overflow buys B20 tokenized
            stocks on Base.
          </p>
        </div>

        <div className="topbar-meta">
          <span className="pill">Base Mainnet Telemetry</span>
          <span className="pill">Base Sepolia Execution</span>
          <a className="pill link" href="/.well-known/agent.json" target="_blank" rel="noreferrer">
            agent.json
          </a>
          <button
            type="button"
            className="btn"
            style={{ padding: "4px 10px" }}
            disabled={telemetryLoading}
            onClick={() => void refreshAll()}
          >
            {telemetryLoading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </header>

      {actionError && (
        <div className="notice-bar notice-danger" role="alert">
          <strong>Action Notice:</strong> {actionError}
        </div>
      )}

      <main className="grid-main">
        <div className="stack">
          <TreasuryWaterfall treasury={treasury} unavailableReason={treasuryErr} />
          <B20MarketTable
            assets={assets}
            selectedTicker={selectedTicker}
            onSelectTicker={setSelectedTicker}
            loading={telemetryLoading}
          />
        </div>

        <div className="stack">
          <AgentControlDesk
            assets={assets}
            selectedTicker={selectedTicker}
            onSelectTicker={setSelectedTicker}
            busyAction={busyAction}
            onRunAction={handleRunAction}
            lastIntelJson={lastIntelJson}
            lastNegativeProof={lastNegativeProof}
          />
          <DecisionTraceLog
            traces={traces}
            recentTxHashes={treasury?.recentEvents?.latestTxHashes ?? []}
          />
        </div>
      </main>

      <footer className="footer">
        <span>
          Informational telemetry only; not investment advice. Tokenized stocks on Base are offered
          under Regulation S exclusively to eligible non-US persons and confer zero shareholder
          voting rights.
        </span>
        <span className="num">Protocol: x402 v2 · ERC-8021 · B20 / ERC-8056</span>
      </footer>
    </div>
  );
}
