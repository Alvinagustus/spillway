import type { TraceEntry } from "../types.js";

interface DecisionTraceLogProps {
  traces: TraceEntry[];
  recentTxHashes: string[];
}

export function DecisionTraceLog({ traces, recentTxHashes }: DecisionTraceLogProps) {
  return (
    <section aria-labelledby="trace-heading">
      <div className="night-panel-head">
        <h3 id="trace-heading" className="night-panel-title">
          Agent Decision Trace
        </h3>
        <span className="night-panel-meta num">ERC-8021 + B20 Memo</span>
      </div>

      {traces.length === 0 ? (
        <p style={{ margin: 0, color: "var(--on-night-muted)", fontSize: 14 }}>
          Run any action on the Control Ticket to inspect deterministic agent observations, smart
          contract guardrails, and live BaseScan receipts.
        </p>
      ) : (
        <ul className="trace-list">
          {traces.map((t) => (
            <li key={t.id} className="trace-item">
              <div className="trace-head">
                <strong>[{t.phase}]</strong>
                <span style={{ color: "var(--on-night-muted)" }}>{t.timestamp}</span>
              </div>
              <div style={{ color: "#e2e8f0" }}>{t.summary}</div>
              {t.txHash && (
                <div className="num" style={{ marginTop: 4, fontSize: 12 }}>
                  TX:{" "}
                  <a
                    className="night-link"
                    href={`https://sepolia.basescan.org/tx/${t.txHash}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t.txHash.slice(0, 14)}…{t.txHash.slice(-10)}
                  </a>
                </div>
              )}
              {t.memo && (
                <div className="num" style={{ color: "var(--on-night-muted)", marginTop: 2, fontSize: 12 }}>
                  Memo: {t.memo.slice(0, 18)}…
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {recentTxHashes.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <div className="metric-label" style={{ marginBottom: 8 }}>
            Recent Treasury Events on Base Sepolia
          </div>
          <div className="num" style={{ display: "flex", flexWrap: "wrap", gap: 12, fontSize: 12 }}>
            {recentTxHashes.slice(0, 5).map((hash) => (
              <a
                key={hash}
                className="night-link"
                href={`https://sepolia.basescan.org/tx/${hash}`}
                target="_blank"
                rel="noreferrer"
              >
                {hash.slice(0, 10)}…
              </a>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
