import type { TreasuryApiResponse } from "../types.js";

interface TreasuryWaterfallProps {
  treasury: TreasuryApiResponse | null;
  unavailableReason: string | null;
}

export function TreasuryWaterfall({ treasury, unavailableReason }: TreasuryWaterfallProps) {
  const h = treasury?.health;
  const reserve = Number(h?.operatingReserve ?? 0);
  const floor = Number(h?.operatingReserveFloor ?? 10);
  const reservePct = floor > 0 ? Math.min(100, (reserve / floor) * 100) : 100;
  const ltvPct = h ? Math.min(100, (h.currentLtvBps / h.maxLtvBps) * 100) : 0;

  return (
    <section aria-labelledby="treasury-heading">
      <div className="night-panel-head">
        <h3 id="treasury-heading" className="night-panel-title">
          Treasury Waterfall &amp; Working Capital
        </h3>
        <span className="night-panel-meta num">
          {treasury ? `Chain ${treasury.chainId} · Builder ${treasury.builderCode}` : "Base Sepolia"}
        </span>
      </div>

      {unavailableReason && (
        <div className="night-alert" role="status">
          <strong>Sepolia runtime notice:</strong> {unavailableReason}. Live Base Mainnet B20
          telemetry remains active.
        </div>
      )}

      {h?.creditFrozen && (
        <div className="night-alert" role="alert">
          <strong>Credit Frozen:</strong>{" "}
          {h.oracleStale
            ? "Chainlink NAV oracle heartbeat expired; execution halted until fresh round arrives."
            : h.priceStale
              ? "B20 uiMultiplier changed; owner multiplier anchor sync required after new Chainlink round."
              : `LTV (${(h.currentLtvBps / 100).toFixed(2)}%) reached max cap (${(
                  h.maxLtvBps / 100
                ).toFixed(2)}%). Overflow buys & new borrows are halted until deleveraged.`}
        </div>
      )}

      <div className="waterfall-metrics">
        <div>
          <div className="metric-label">1. Operating Reserve</div>
          <div className="metric-val">{h ? `${h.operatingReserve} USDC` : "—"}</div>
          <div className="metric-sub num">
            Floor: {h ? `${h.operatingReserveFloor} USDC` : "—"}
          </div>
          <div className="bar-rail">
            <div
              className={`bar-fill ${reservePct >= 100 ? "bar-fill-ok" : ""}`}
              style={{ width: `${reservePct}%` }}
            />
          </div>
        </div>

        <div>
          <div className="metric-label">2. Working-Capital Debt</div>
          <div className="metric-val">{h ? `${h.debtUsdc} USDC` : "—"}</div>
          <div className="metric-sub num">
            LTV: {h ? `${(h.currentLtvBps / 100).toFixed(2)}% / ${(h.maxLtvBps / 100).toFixed(0)}%` : "—"}
          </div>
          <div className="bar-rail">
            <div
              className={`bar-fill ${h?.creditFrozen ? "bar-fill-danger" : ""}`}
              style={{ width: `${ltvPct}%` }}
            />
          </div>
        </div>

        <div>
          <div className="metric-label">3. B20 Stock Treasury</div>
          <div className="metric-val">{h ? `${h.b20UiShares} sh` : "—"}</div>
          <div className="metric-sub num">
            Collateral: {h ? `$${h.collateralValueUsdc}` : "—"}
          </div>
          <div className="bar-rail">
            <div
              className="bar-fill bar-fill-ok"
              style={{ width: h && Number(h.b20UiShares) > 0 ? "100%" : "0%" }}
            />
          </div>
        </div>
      </div>

      <table className="night-kv">
        <tbody>
          <tr>
            <th>Investable Surplus Queue</th>
            <td>{h ? `${h.investableSurplus} USDC` : "—"}</td>
          </tr>
          <tr>
            <th>B20 Raw Balance vs UI Shares (8 dec)</th>
            <td>{h ? `${h.b20RawBalance} raw / ${h.b20UiShares} UI` : "—"}</td>
          </tr>
          <tr>
            <th>Chainlink NAV Oracle Price (Primary UI Share)</th>
            <td>
              {h
                ? `$${h.referencePriceUsdc} USDC (${h.oracleStale ? "STALE" : "FRESH"})`
                : "—"}
            </td>
          </tr>
          {treasury?.portfolio && treasury.portfolio.length > 0 && (
            <tr>
              <th>Registered B20 Vault Assets</th>
              <td>
                {treasury.portfolio
                  .map((p) => `${p.symbol}: ${Number(p.uiShares).toFixed(4)} sh ($${Number(p.collateralValueUsdc).toFixed(2)})`)
                  .join(" · ")}
              </td>
            </tr>
          )}
          <tr>
            <th>Treasury Contract (Base Sepolia)</th>
            <td>
              {treasury ? (
                <a
                  className="night-link"
                  href={`https://sepolia.basescan.org/address/${treasury.treasuryAddress}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {treasury.treasuryAddress.slice(0, 10)}…{treasury.treasuryAddress.slice(-8)}
                </a>
              ) : (
                "—"
              )}
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}
