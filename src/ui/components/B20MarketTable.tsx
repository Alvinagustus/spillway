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
    <div>
      <div className="market-scroll">
        <table className="market-table">
          <thead>
            <tr>
              <th>Ticker</th>
              <th>Issuer</th>
              <th className="right">Token NAV</th>
              <th className="right">uiMultiplier</th>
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
                      <span className="status-tag status-warn">{a.multiplierFormatted}x</span>
                    ) : (
                      `${a.multiplierFormatted}x`
                    )}
                  </td>
                  <td className="right num">
                    <strong>${a.impliedSharePriceUsd}</strong>
                  </td>
                  <td className="right num">{a.uiShares}</td>
                  <td className="right">
                    <span
                      className={`status-tag ${
                        a.isTransfersPaused
                          ? "status-down"
                          : a.navStatus === "LIVE"
                            ? "status-up"
                            : "status-warn"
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

      <div className="table-foot-note">
        <span className="num">
          {loading
            ? "Syncing Base Mainnet multicall…"
            : `${assets.length} Coinbase B20 precompiles · Chain 8453`}
        </span>
        <span>
          Click any row to load it into the <a href="#desk" className="link-blue">x402 Control Ticket</a>
        </span>
      </div>
    </div>
  );
}
