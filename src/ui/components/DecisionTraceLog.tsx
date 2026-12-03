import type { TraceEntry } from "../types.js";

interface DecisionTraceLogProps {
  traces: TraceEntry[];
  recentTxHashes: string[];
}

export function DecisionTraceLog({ traces, recentTxHashes }: DecisionTraceLogProps) {
  return (
    <section className="panel" aria-labelledby="trace-heading">
      <div className="panel-header">
        <h2 id="trace-heading" className="panel-title">
          Agent Decision Trace &amp; Onchain Receipts
        </h2>
        <span className="panel-meta num">ERC-8021 + B20 Memo</span>
      </div>

      {traces.length === 0 ? (
        <p style={{ margin: 0, color: "var(--ink-muted)" }}>
          Execute any control-desk action to inspect deterministic agent observations, smart
          contract guardrails, and BaseScan transaction receipts.
        </p>
      ) : (
        <ul className="trace-list">
          {traces.map((t) => (
            <li key={t.id} className="trace-item">
              <div className="trace-head">
                <strong>[{t.phase}]</strong>
                <span style={{ color: "var(--ink-muted)" }}>{t.timestamp}</span>
              </div>
              <div>{t.summary}</div>
              {t.txHash && (
                <div className="num" style={{ marginTop: 4 }}>
                  TX:{" "}
                  <a
                    className="link"
                    href={`https://sepolia.basescan.org/tx/${t.txHash}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t.txHash.slice(0, 14)}…{t.txHash.slice(-10)}
                  </a>
                </div>
              )}
              {t.memo && (
                <div className="num" style={{ color: "var(--ink-muted)", marginTop: 2 }}>
                  Memo: {t.memo.slice(0, 18)}…
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {recentTxHashes.length > 0 && (
        <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--border)" }}>
          <div className="field-label" style={{ marginBottom: 6 }}>
            Recent Treasury Events on Base Sepolia
          </div>
          <div className="num" style={{ display: "flex", flexWrap: "wrap", gap: 10, fontSize: 12 }}>
            {recentTxHashes.slice(0, 5).map((hash) => (
              <a
                key={hash}
                className="link"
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
