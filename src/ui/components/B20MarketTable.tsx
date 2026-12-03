import type { B20AssetTelemetry } from "../types.js";

interface B20MarketTableProps {
  assets: B20AssetTelemetry[];
  selectedTicker: string;
  onSelectTicker: (ticker: string) => void;
  loading: boolean;
}

export function B20MarketTable({
  assets,
  selectedTicker,
  onSelectTicker,
  loading,
}: B20MarketTableProps) {
  return (
    <section className="panel" aria-labelledby="market-heading">
      <div className="panel-header">
        <h2 id="market-heading" className="panel-title">
          Live Base Mainnet B20 &amp; Chainlink NAV Feed
        </h2>
        <span className="panel-meta num">
          {loading ? "Syncing multicall…" : `${assets.length} precompiles · Chain 8453`}
        </span>
      </div>

      <div className="market-scroll">
        <table className="market-table">
          <thead>
            <tr>
              <th>Ticker</th>
              <th>Company</th>
              <th className="right">Token NAV</th>
              <th className="right">Multiplier</th>
              <th className="right">Implied Share</th>
              <th className="right">UI Supply</th>
              <th className="right">Oracle</th>
            </tr>
          </thead>
          <tbody>
            {assets.map((a) => {
              const active = a.ticker === selectedTicker;
              return (
                <tr
                  key={a.ticker}
                  className={`market-row ${active ? "market-row-active" : ""}`}
                  onClick={() => onSelectTicker(a.ticker)}
                >
                  <td className="num">
                    <strong>{a.ticker}</strong>
                  </td>
                  <td>{a.company}</td>
                  <td className="right num">${a.tokenNavUsd}</td>
                  <td className="right num">
                    {a.corporateActionDetected ? (
                      <span className="pill pill-warn">{a.multiplierFormatted}x</span>
                    ) : (
                      `${a.multiplierFormatted}x`
                    )}
                  </td>
                  <td className="right num">${a.impliedSharePriceUsd}</td>
                  <td className="right num">{a.uiShares}</td>
                  <td className="right">
                    <span
                      className={`pill ${
                        a.isTransfersPaused
                          ? "pill-danger"
                          : a.navStatus === "LIVE"
                            ? "pill-ok"
                            : "pill-warn"
                      }`}
                    >
                      {a.isTransfersPaused ? "PAUSED" : a.navStatus}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
