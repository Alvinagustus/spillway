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
    <section className="panel" aria-labelledby="treasury-heading">
      <div className="panel-header">
        <h2 id="treasury-heading" className="panel-title">
          Treasury Waterfall &amp; Working-Capital Ledger
        </h2>
        <span className="panel-meta num">
          {treasury ? `Chain ${treasury.chainId} · Builder ${treasury.builderCode}` : "Base Sepolia"}
        </span>
      </div>

      {unavailableReason && (
        <div className="notice-bar" role="status">
          <strong>Sepolia execution runtime not configured yet:</strong> {unavailableReason}. Live
          Base Mainnet B20 telemetry below remains active.
        </div>
      )}

      {h?.creditFrozen && (
        <div className="notice-bar notice-danger" role="alert">
          <strong>Credit Frozen:</strong>{" "}
          {h.priceStale
            ? "B20 uiMultiplier changed; reference price re-anchor required."
            : `LTV (${(h.currentLtvBps / 100).toFixed(2)}%) reached max cap (${(
                h.maxLtvBps / 100
              ).toFixed(2)}%). Overflow buys & new borrows are halted until deleveraged.`}
        </div>
      )}

      <div className="waterfall-track">
        <div className="stage-box">
          <div className="stage-label">1. Operating Reserve (Locked)</div>
          <div className="stage-value">{h ? `${h.operatingReserve} USDC` : "—"}</div>
          <div className="stage-sub num">
            Floor: {h ? `${h.operatingReserveFloor} USDC` : "—"}
          </div>
          <div className="bar-rail">
            <div
              className={`bar-fill ${reservePct >= 100 ? "bar-fill-ok" : ""}`}
              style={{ width: `${reservePct}%` }}
            />
          </div>
        </div>

        <div className="stage-box">
          <div className="stage-label">2. Working-Capital Debt</div>
          <div className="stage-value">{h ? `${h.debtUsdc} USDC` : "—"}</div>
          <div className="stage-sub num">
            LTV: {h ? `${(h.currentLtvBps / 100).toFixed(2)}% / ${(h.maxLtvBps / 100).toFixed(0)}%` : "—"}
          </div>
          <div className="bar-rail">
            <div
              className={`bar-fill ${h?.creditFrozen ? "bar-fill-danger" : ""}`}
              style={{ width: `${ltvPct}%` }}
            />
          </div>
        </div>

        <div className="stage-box">
          <div className="stage-label">3. B20 Stock Treasury (Overflow)</div>
          <div className="stage-value">{h ? `${h.b20UiShares} sh` : "—"}</div>
          <div className="stage-sub num">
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

      <table className="kv-table">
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
            <th>Treasury Reference Price (per 1.0 UI Share)</th>
            <td>{h ? `$${h.referencePriceUsdc} USDC` : "—"}</td>
          </tr>
          <tr>
            <th>Treasury Contract (Base Sepolia)</th>
            <td>
              {treasury ? (
                <a
                  className="link"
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
