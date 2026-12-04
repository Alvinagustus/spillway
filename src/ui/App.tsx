import { useCallback, useEffect, useState } from "react";
import { AgentControlDesk } from "./components/AgentControlDesk.js";
import { B20MarketTable } from "./components/B20MarketTable.js";
import { DecisionTraceLog } from "./components/DecisionTraceLog.js";
import { SpillwayHeroVisual } from "./components/SpillwayHeroVisual.js";
import { TreasuryWaterfall } from "./components/TreasuryWaterfall.js";
import type { B20AssetTelemetry, TraceEntry, TreasuryApiResponse } from "./types.js";

const GITHUB_URL =
  (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_GITHUB_URL ||
  "https://github.com/alvinagustus/spillway";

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
    reverted: boolean;
    errorName: string;
    rawMessage: string;
  } | null>(null);
  const [lastFaucetClaim, setLastFaucetClaim] = useState<{
    recipient: string;
    amountUsdc: string;
    newBalanceUsdc: string;
    txHash: string;
    usdcAddress: string;
  } | null>(null);
  const [traces, setTraces] = useState<TraceEntry[]>([]);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 40);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const pushTrace = useCallback((entry: Omit<TraceEntry, "id" | "timestamp">) => {
    setTraces((prev) => [
      {
        id: `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        timestamp: new Date().toLocaleTimeString(),
        ...entry,
      },
      ...prev.slice(0, 14),
    ]);
  }, []);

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
        const errBody = (await trRes.json().catch(() => ({}))) as {
          detail?: string;
          error?: string;
        };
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
          const { agentCycle: cycle, ...buyerIntel } = data.result;
          setLastIntelJson(JSON.stringify(buyerIntel, null, 2));
          if (cycle?.strategyDecision) {
            const dec = cycle.strategyDecision;
            pushTrace({
              phase: "DECIDE",
              summary: `[${dec.regime}] ${dec.rationale}`,
            });
          }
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
        } else if (action === "claim_testnet_faucet" && data.txHash) {
          setLastFaucetClaim({
            recipient: data.recipient,
            amountUsdc: data.amountUsdc,
            newBalanceUsdc: data.newBalanceUsdc,
            txHash: data.txHash,
            usdcAddress: data.usdcAddress,
          });
          pushTrace({
            phase: "EXECUTE",
            summary: `Testnet Faucet minted ${data.amountUsdc} MockUSDC to ${String(data.recipient).slice(0, 8)}…${String(data.recipient).slice(-6)}`,
            txHash: data.txHash,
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
    <div>
      {/* Sticky 3-Zone Navigation */}
      <nav className={`site-nav ${scrolled ? "site-nav--scrolled" : ""}`} aria-label="Primary">
        <div className="wrap nav-inner">
          <a href="#top" className="nav-brand">
            Spillway
          </a>
          <div className="nav-links">
            <a href="#how" className="nav-link">
              How it works
            </a>
            <a href="#markets" className="nav-link">
              Markets
            </a>
            <a href="#desk" className="nav-link">
              Live desk
            </a>
            <a href="#proof" className="nav-link">
              Proof &amp; FAQ
            </a>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer" className="nav-link">
              GitHub ↗
            </a>
          </div>
          <a href="#desk" className="nav-cta">
            Open live desk
          </a>
        </div>
      </nav>

      {/* 1. Dark Atmospheric Hero + Bottom Live Ticker Tape */}
      <header id="top" className="hero">
        <div className="wrap hero-grid">
          <div>
            <h1 className="hero-title">Reserve first. Overflow into stocks.</h1>
            <p className="hero-lede">
              An autonomous treasury rail on Base. Paid x402 intelligence revenue fills the
              agent&apos;s operating reserve floor first; only the overflow buys B20 tokenized
              stocks as working-capital collateral.
            </p>
            <div className="hero-actions">
              <a href="#desk" className="btn-pill btn-pill-primary">
                Try live x402 desk
              </a>
              <a href="#proof" className="btn-pill btn-pill-ghost">
                Inspect onchain proof
              </a>
            </div>
            <div className="hero-status num">
              <span>Base Mainnet Telemetry (8453)</span>
              <span>·</span>
              <span>Base Sepolia Execution (84532)</span>
              <span>·</span>
              <a href="/.well-known/agent.json" target="_blank" rel="noreferrer" className="night-link">
                agent.json
              </a>
            </div>
          </div>

          <SpillwayHeroVisual health={treasury?.health} builderCode={treasury?.builderCode} />
        </div>

        {/* Full-Bleed Live B20 Ticker Tape (Infinite Marquee) */}
        <div className="ticker-tape" aria-label="Live Base Mainnet B20 prices">
          {assets.length > 0 ? (
            <div className="ticker-track num">
              <div className="ticker-group">
                <span style={{ color: "var(--muted)", fontWeight: 600 }}>BASE B20 LIVE</span>
                {assets.map((a) => (
                  <span key={`t1-${a.ticker}`} className="ticker-item">
                    <strong>{a.ticker}</strong>
                    <span>${a.impliedSharePriceUsd}</span>
                    {a.corporateActionDetected && (
                      <span className="ticker-split">
                        {Number(a.multiplierFormatted).toFixed(2)}x
                      </span>
                    )}
                  </span>
                ))}
              </div>
              <div className="ticker-group" aria-hidden="true">
                <span style={{ color: "var(--muted)", fontWeight: 600 }}>BASE B20 LIVE</span>
                {assets.map((a) => (
                  <span key={`t2-${a.ticker}`} className="ticker-item">
                    <strong>{a.ticker}</strong>
                    <span>${a.impliedSharePriceUsd}</span>
                    {a.corporateActionDetected && (
                      <span className="ticker-split">
                        {Number(a.multiplierFormatted).toFixed(2)}x
                      </span>
                    )}
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <div className="ticker-group num">
              <span style={{ color: "var(--muted)" }}>Loading 10 Base Mainnet B20 feeds…</span>
            </div>
          )}
        </div>
      </header>

      {/* 2. Light Paper Band: How Spillway Works */}
      <section id="how" className="band-paper">
        <div className="wrap">
          <div className="section-head">
            <h2 className="section-title">Earn first, lock runway, invest only surplus.</h2>
            <p className="section-intro">
              Most agent treasuries gamble their operating cash. Spillway enforces the reserve floor
              in Solidity before a single cent buys stock exposure.
            </p>
          </div>

          <div className="how-grid">
            <div>
              <div className="how-step-num">01 / COLLECT</div>
              <h3 className="how-step-title">Monetize B20 intel via x402</h3>
              <p className="how-step-body">
                Clients request <code>/api/intel/:ticker</code>, receive HTTP 402, and settle
                0.10 USDC via EIP-3009 directly into <code>SpillwayTreasury</code>.
              </p>
            </div>
            <div>
              <div className="how-step-num">02 / PROTECT</div>
              <h3 className="how-step-title">Fill operating reserve &amp; repay debt</h3>
              <p className="how-step-body">
                Incoming revenue tops up the locked USDC reserve floor first and clears any
                outstanding working-capital debt before overflow is unlocked.
              </p>
            </div>
            <div>
              <div className="how-step-num">03 / OVERFLOW</div>
              <h3 className="how-step-title">Accumulate B20 &amp; cap credit at 30% LTV</h3>
              <p className="how-step-body">
                Surplus buys B20 stock exposure with ERC-8021 Builder Code attribution. If reserve
                dips, the agent draws capped credit or deleverages automatically.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Light Alt Band: Live Base Mainnet B20 Markets */}
      <section id="markets" className="band-paper-alt">
        <div className="wrap">
          <div className="section-head">
            <h2 className="section-title">Live Base Mainnet B20 &amp; Chainlink NAV.</h2>
            <p className="section-intro">
              Read directly from Coinbase B20 precompiles and Chainlink feeds on Chain 8453,
              normalizing stock splits via <code>uiMultiplier()</code>.
            </p>
          </div>

          <B20MarketTable
            assets={assets}
            selectedTicker={selectedTicker}
            onSelectTicker={setSelectedTicker}
            loading={telemetryLoading}
          />
        </div>
      </section>

      {/* 4. Dark Band: Live Treasury Telemetry + Raised Paper Control Ticket */}
      <section id="desk" className="band-night">
        <div className="wrap">
          <div className="section-head">
            <h2 className="section-title">Live treasury desk on Base Sepolia.</h2>
            <p className="section-intro">
              Execute real x402 settlements, pay operating costs, draw capped working capital, or
              test the onchain <code>ReserveFloorProtected</code> revert guard.
            </p>
          </div>

          {actionError && (
            <div className="night-alert" role="alert">
              <strong>Action Notice:</strong> {actionError}
            </div>
          )}

          <div className="desk-grid">
            <div style={{ display: "flex", flexDirection: "column", gap: 40 }}>
              <TreasuryWaterfall treasury={treasury} unavailableReason={treasuryErr} />
              <DecisionTraceLog
                traces={traces}
                recentTxHashes={treasury?.recentEvents?.latestTxHashes ?? []}
              />
            </div>

            <AgentControlDesk
              assets={assets}
              selectedTicker={selectedTicker}
              onSelectTicker={setSelectedTicker}
              busyAction={busyAction}
              onRunAction={handleRunAction}
              lastIntelJson={lastIntelJson}
              lastNegativeProof={lastNegativeProof}
              usdcAddress={treasury?.usdcAddress ?? "0xe3f86122e83e9ba8b11539a00107b88355ac8772"}
              lastFaucetClaim={lastFaucetClaim}
            />
          </div>
        </div>
      </section>

      {/* 5. Light Paper Band: Onchain Proof & FAQ */}
      <section id="proof" className="band-paper">
        <div className="wrap">
          <div className="section-head">
            <h2 className="section-title">Verified onchain, open to inspect.</h2>
            <p className="section-intro">
              Every reserve lock, overflow B20 purchase, and ERC-8021 builder attribution is
              verifiable on Base Sepolia and in the public source repository.
            </p>
          </div>

          <div className="proof-grid">
            <div>
              <div className="field-label">Treasury Contract (Sepolia)</div>
              <div className="proof-val">
                {treasury ? (
                  <a
                    className="link-blue"
                    href={`https://sepolia.basescan.org/address/${treasury.treasuryAddress}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {treasury.treasuryAddress.slice(0, 10)}…{treasury.treasuryAddress.slice(-8)} ↗
                  </a>
                ) : (
                  "0x9fb291d1…86a2"
                )}
              </div>
            </div>
            <div>
              <div className="field-label">ERC-8021 Builder Code</div>
              <div className="proof-val">{treasury?.builderCode ?? "bc_p16u0hwo"}</div>
            </div>
            <div>
              <div className="field-label">Agent Discovery</div>
              <div className="proof-val">
                <a className="link-blue" href="/.well-known/agent.json" target="_blank" rel="noreferrer">
                  /.well-known/agent.json ↗
                </a>
              </div>
            </div>
            <div>
              <div className="field-label">Source Repository</div>
              <div className="proof-val">
                <a className="link-blue" href={GITHUB_URL} target="_blank" rel="noreferrer">
                  GitHub (MIT) ↗
                </a>
              </div>
            </div>
          </div>

          <div className="faq-list">
            <details className="faq-item">
              <summary>
                <span>How does the reserve-first waterfall prevent over-investing?</span>
                <span className="num">+</span>
              </summary>
              <p className="faq-answer">
                <code>SpillwayTreasury.sol</code> separates <code>operatingReserve</code> from{" "}
                <code>investableSurplus</code>. Calling <code>investOverflow()</code> while
                surplus is below the requested amount reverts onchain with{" "}
                <code>ReserveFloorProtected</code>, making operating cash mathematically
                untouchable by stock purchases. Furthermore, because Chainlink equity NAV feeds
                stop updating on weekends and market holidays, after more than 24 hours (
                <code>maxOracleDelay = 86,400s</code>) the contract intentionally freezes all B20
                purchases, new credit draws, and collateral deleveraging onchain (
                <code>StaleOraclePrice</code>) — which is why funding the locked USDC{" "}
                <code>operatingReserve</code> floor first is mandatory so weekend compute, RPC, and
                API bills keep getting paid while stock rails are frozen.
              </p>
            </details>
            <details className="faq-item">
              <summary>
                <span>Why does SNDKc show an 8.00x multiplier?</span>
                <span className="num">+</span>
              </summary>
              <p className="faq-answer">
                Coinbase B20 tokens adjust for stock splits and dividends via{" "}
                <code>uiMultiplier()</code>. Dividing Chainlink Token NAV by{" "}
                <code>uiMultiplier()</code> yields the true implied share price, and{" "}
                <code>SpillwayTreasury</code> freezes credit if the multiplier drifts before
                re-anchoring.
              </p>
            </details>
            <details className="faq-item">
              <summary>
                <span>What is the difference between Mainnet and Sepolia here?</span>
                <span className="num">+</span>
              </summary>
              <p className="faq-answer">
                Market prices, supplies, pause flags, and <code>uiMultiplier()</code> are read live
                from Base Mainnet (Chain 8453). All x402 EIP-3009 USDC settlements, B20 overflow
                buys, and working-capital credit draws execute on Base Sepolia (Chain 84532).
              </p>
            </details>
            <details className="faq-item">
              <summary>
                <span>Can an AI/LLM model replace the deterministic controller?</span>
                <span className="num">+</span>
              </summary>
              <div className="faq-answer">
                <p style={{ marginTop: 0 }}>
                  Yes — and Spillway is completely framework-agnostic. The live public desk runs our
                  multi-asset <code>quant-v2</code> strategist for zero-key reproducibility, while
                  any OpenAI-compatible LLM or agent framework (Coinbase AgentKit, Gemini/OpenAI/Anthropic
                  SDKs, LangGraph, ElizaOS, Vercel AI SDK, or custom Node/Python) plugs directly in
                  via <code>npm run demo:ai</code>. Unsafe or over-aggressive LLM proposals are
                  hard-clamped in <code>decideOverflowStrategy()</code> (<code>llmClamped: true</code>)
                  and bounded onchain by <code>SpillwayTreasury.sol</code>.
                </p>
                <div className="field-label" style={{ marginTop: 12 }}>
                  Verified Onchain AI Execution ($0.10 x402 → NVDAc on Base Sepolia v3)
                </div>
                <pre className="ticket-code" style={{ maxHeight: 240 }}>{`{
  "mode": "llm-clamped-v2",
  "regime": "AGGRESSIVE_ACCUMULATE",
  "selectedTicker": "NVDAc",
  "allocationBps": 10000,
  "plannedSpendUsdc": "0.100002",
  "rationale": "LLM advisor selected NVDAc @ 100% (AGGRESSIVE_ACCUMULATE): NVDAc has the highest score (100), live NAV, and a fresh 132s quote; SNDKc is close but lower-scored, while TSLAc is stale at 2156s.",
  "llmClamped": false,
  "erc8021BuilderCode": "bc_p16u0hwo"
}`}</pre>
                <p style={{ marginTop: 8, marginBottom: 0, fontSize: 13 }}>
                  Onchain BaseScan Proofs:{" "}
                  <a
                    className="link-blue"
                    href="https://sepolia.basescan.org/tx/0x72920adbe367a937b92ad4b8bd3618f59fe03248610fd761f18be844552c17b7"
                    target="_blank"
                    rel="noreferrer"
                  >
                    x402 Settlement (0x7292…17b7) ↗
                  </a>{" "}
                  ·{" "}
                  <a
                    className="link-blue"
                    href="https://sepolia.basescan.org/tx/0x716e90515e62ba0aa570f4a51303ac1b515e21fe51bd24b628b6ebd3c99442e8"
                    target="_blank"
                    rel="noreferrer"
                  >
                    syncRevenue (0x716e…42e8) ↗
                  </a>{" "}
                  ·{" "}
                  <a
                    className="link-blue"
                    href="https://sepolia.basescan.org/tx/0x8b4a2ebb59d470b3b0ac9333f08594397d41dabb8a168762cb0bc3ca2e9b4d57"
                    target="_blank"
                    rel="noreferrer"
                  >
                    investOverflow NVDAc (0x8b4a…4d57) ↗
                  </a>
                </p>
              </div>
            </details>
            <details className="faq-item">
              <summary>
                <span>What are the testnet limitations, and what is required for Mainnet production?</span>
                <span className="num">+</span>
              </summary>
              <p className="faq-answer">
                Spillway is currently limited to <strong>Base Sepolia Testnet</strong> for the
                hackathon using <code>MockUSDC</code> (with public <code>claimFaucet()</code> for
                external x402 testers), <code>B20SpecToken</code>,{" "}
                <code>ChainlinkNavFeedMock</code> (auto-restoring simulated crashes after 5 minutes
                or via <em>Reset / Sync Live Oracle</em>), and <code>RfqLiquidityVenue</code>{" "}
                (while reading live market data from Base Mainnet), with operating-cost payouts
                routed to the operator&apos;s billing wallet and paid x402 outputs emitting
                machine-only treasury gate signals (<code>ALLOCATE / WAIT / TRIM / BLOCK</code>,
                never human investment advice). Moving to Base Mainnet production requires: (1)
                wiring native B20 precompiles + Chainlink&apos;s Base L2 Sequencer Uptime Feed with a
                grace period, (2) replacing <code>RfqLiquidityVenue</code> with a DEX{" "}
                <code>IB20ExecutionVenue</code> adapter and real pool-depth liquidity metrics, (3)
                adding an onchain <code>vendorWhitelist</code> and daily cap to{" "}
                <code>spendOperatingCost</code>, (4) requiring lender co-approval or timelocks on{" "}
                <code>registerAsset</code>, and (5) KMS/HSM signing, multisig ownership, locked
                demo routes, and an independent third-party audit.
              </p>
            </details>
          </div>
        </div>
      </section>

      {/* Footer with Full Risk & Regulatory Disclaimers + GitHub */}
      <footer className="site-footer">
        <div className="wrap">
          <div className="footer-top">
            <strong style={{ color: "#ffffff", fontFamily: "var(--display)", fontSize: 18 }}>
              Spillway
            </strong>
            <div className="footer-links">
              <a href={GITHUB_URL} target="_blank" rel="noreferrer">
                GitHub Repository
              </a>
              <a href="/.well-known/agent.json" target="_blank" rel="noreferrer">
                A2A Agent Card
              </a>
              <a
                href={`https://sepolia.basescan.org/address/${treasury?.treasuryAddress || "0x9fb291d18da431fbfd133fa4d762e9a714c686a2"}`}
                target="_blank"
                rel="noreferrer"
              >
                BaseScan Sepolia
              </a>
            </div>
          </div>

          <p className="footer-disclaimer">
            <strong>Risk &amp; Regulatory Disclaimer:</strong> Spillway smart contracts deployed on
            Base Sepolia are experimental, unaudited, and provided strictly for hackathon
            demonstration and research purposes. Nothing on this site constitutes financial, legal,
            or investment advice. Informational telemetry is read from Base Mainnet B20 precompiles
            and Chainlink feeds without warranty of uptime or accuracy. Tokenized stocks on Base are
            offered under Regulation S exclusively to eligible non-US persons and confer zero
            shareholder voting rights; US-origin execution requests are blocked (HTTP 451). Released
            under the MIT License.
          </p>
        </div>
      </footer>
    </div>
  );
}
