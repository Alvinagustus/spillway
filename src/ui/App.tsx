import { useCallback, useEffect, useState } from "react";
import type { B20AssetTelemetry, TreasuryApiResponse } from "./types.js";

type TabId = "overview" | "try" | "judges" | "agents" | "mainnet";

interface TalkLogEntry {
  id: string;
  status: number;
  summary: string;
  txHash?: string;
}

interface JudgeCheckResult {
  status: "idle" | "running" | "pass" | "fail";
  detail: string;
}

interface AgentDecisionView {
  mode: string;
  regime: string;
  selectedTicker: string | null;
  allocationBps: number;
  plannedSpendUsdc: string;
  retainedBufferUsdc: string;
  rationale: string;
  llmClamped: boolean;
  proposal?: { selectedTicker: string; allocationBps: number; thesis: string };
  rankings?: Array<{
    ticker: string;
    compositeScore: number;
    navStatus: string;
    impliedSharePriceUsd: string;
  }>;
}

const GITHUB_URL =
  (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_GITHUB_URL ||
  "https://github.com/Alvinagustus/spillway";

const DEFAULT_TREASURY = "0x9fb291d18da431fbfd133fa4d762e9a714c686a2";
const DEFAULT_USDC = "0xe3f86122e83e9ba8b11539a00107b88355ac8772";

const RECORDED_STEPS = [
  {
    kicker: "01 · REVERT GUARD",
    title: "ReserveFloorProtected",
    short: "Illegal stock buy before 10 USDC floor hard-reverted onchain.",
    detail: "simulateIllegalReserveSpend(5 USDC) reverted onchain with ReserveFloorProtected(5000000, 0).",
    txUrl: `https://sepolia.basescan.org/address/${DEFAULT_TREASURY}`,
    txLabel: "SpillwayTreasury 0x9fb2…86a2",
  },
  {
    kicker: "02 · RESERVE FILL",
    title: "10.00 / 10 USDC locked",
    short: "2× EIP-3009 x402 settlements routed to operatingReserve first.",
    detail: "EIP-3009 settlements 0x687e…f4e7 & 0x7566…d737 filled operatingReserve to 10.00 USDC.",
    txUrl: "https://sepolia.basescan.org/tx/0x7566f132a5666bda4d9fc1981b0c6e2257f3e8fcbeec645054d0bc77f873d737",
    txLabel: "BaseScan 0x7566…d737",
  },
  {
    kicker: "03 · SPLIT OVERFLOW",
    title: "SNDKc (8.00x) bought",
    short: "$5 overflow routed via RfqLiquidityVenue (15 bps spread).",
    detail: "investOverflowAsset acquired SNDKc (8.00x split multiplier) while keeping 10 USDC locked.",
    txUrl: "https://sepolia.basescan.org/tx/0x7b96df8871d909e91f3ceecefe8ea4cf21ba942e3890c91dcc00fed40e70e24b",
    txLabel: "BaseScan 0x7b96…e24b",
  },
  {
    kicker: "04 · AI + X402 $0.10",
    title: "llm-clamped-v2 → NVDAc",
    short: "Signed EIP-191 intel + ERC-8021 bc_p16u0hwo verified.",
    detail: "$0.10 x402 settlement (0x7292…17b7) triggered live LLM advisor -> investOverflowAsset(NVDAc).",
    txUrl: "https://sepolia.basescan.org/tx/0x8b4a2ebb59d470b3b0ac9333f08594397d41dabb8a168762cb0bc3ca2e9b4d57",
    txLabel: "BaseScan 0x8b4a…4d57",
  },
];

const JUDGE_CHECKS = [
  {
    id: "telemetry",
    title: "1. Base Mainnet 10-Asset B20 Multicall",
    desc: "GET /api/telemetry reads live Chain 8453 B20 precompiles + Chainlink NAV.",
  },
  {
    id: "split",
    title: "2. SNDKc 8.00x Split Normalization",
    desc: "Divides raw Chainlink Token NAV by B20 uiMultiplier() = 8e18.",
  },
  {
    id: "x402",
    title: "3. Unpaid x402 Gate Returns HTTP 402",
    desc: "GET /api/intel/SNDKc returns HTTP 402 with PAYMENT-REQUIRED header.",
  },
  {
    id: "revert",
    title: "4. ReserveFloorProtected Revert Guard",
    desc: "Attempting to invest operatingReserve reverts onchain in Solidity.",
  },
  {
    id: "treasury",
    title: "5. SpillwayTreasury v3 Live Health & Logs",
    desc: "GET /api/treasury reads 0x9fb2…86a2 + 45k-block event history.",
  },
  {
    id: "agentcard",
    title: "6. A2A Agent Card & ERC-8021 Attribution",
    desc: "GET /.well-known/agent.json publishes x402/v2 and bc_p16u0hwo.",
  },
  {
    id: "health",
    title: "7. Dual-Network Configuration (8453 → 84532)",
    desc: "GET /api/health confirms Mainnet telemetry and Sepolia execution.",
  },
];

function resolveInitialTab(): TabId {
  if (typeof window === "undefined") return "overview";
  const hash = window.location.hash.replace(/^#/, "") as TabId;
  if (["overview", "try", "judges", "agents", "mainnet"].includes(hash)) {
    return hash;
  }
  return "overview";
}

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>(resolveInitialTab);
  const [assets, setAssets] = useState<B20AssetTelemetry[]>([]);
  const [treasury, setTreasury] = useState<TreasuryApiResponse | null>(null);
  const [treasuryErr, setTreasuryErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [replayIdx, setReplayIdx] = useState(0);

  // Try-it interactive state
  const [selectedTicker, setSelectedTicker] = useState("NVDAc");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastIntelJson, setLastIntelJson] = useState<string | null>(null);
  const [lastNegativeProof, setLastNegativeProof] = useState<{
    reverted: boolean;
    errorName: string;
    rawMessage: string;
  } | null>(null);
  const [lastAgentDecision, setLastAgentDecision] = useState<AgentDecisionView | null>(null);
  const [faucetAddr, setFaucetAddr] = useState("");
  const [lastFaucetClaim, setLastFaucetClaim] = useState<{
    recipient: string;
    amountUsdc: string;
    newBalanceUsdc: string;
    txHash: string;
  } | null>(null);
  const [talkLog, setTalkLog] = useState<TalkLogEntry[]>([]);

  // For judges & mainnet live check state
  const [checks, setChecks] = useState<Record<string, JudgeCheckResult>>({});
  const [mainnetCheck, setMainnetCheck] = useState<JudgeCheckResult>({ status: "idle", detail: "" });
  const [copiedCmd, setCopiedCmd] = useState(false);

  const pushTalk = useCallback((status: number, summary: string, txHash?: string) => {
    setTalkLog((prev) => [
      { id: `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`, status, summary, txHash },
      ...prev.slice(0, 14),
    ]);
  }, []);

  const switchTab = useCallback((tab: TabId) => {
    setActiveTab(tab);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", `#${tab}`);
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, []);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      const [telRes, trRes] = await Promise.all([fetch("/api/telemetry"), fetch("/api/treasury")]);
      if (telRes.ok) {
        const telJson = (await telRes.json()) as { assets?: B20AssetTelemetry[] };
        if (telJson.assets) {
          setAssets(telJson.assets);
          pushTalk(200, `GET /api/telemetry -> ${telJson.assets.length} Base Mainnet B20 precompiles`);
        }
      }
      if (trRes.ok) {
        const trJson = (await trRes.json()) as TreasuryApiResponse;
        setTreasury(trJson);
        setTreasuryErr(null);
        pushTalk(
          200,
          `GET /api/treasury -> ${trJson.treasuryAddress.slice(0, 8)}…${trJson.treasuryAddress.slice(-6)} (${trJson.recentEvents?.latestTxHashes?.length ?? 0} recent txs)`,
        );
      } else {
        const errBody = (await trRes.json().catch(() => ({}))) as { detail?: string; error?: string };
        setTreasuryErr(errBody.detail || errBody.error || `HTTP ${trRes.status}`);
      }
    } catch (err) {
      setTreasuryErr(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [pushTalk]);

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
          pushTalk(res.status, `POST /api/demo/action (${action}) -> ${msg}`);
          return;
        }

        if (action === "buy_intel_x402" && data.result) {
          const { agentCycle: cycle, ...buyerIntel } = data.result;
          setLastIntelJson(JSON.stringify(buyerIntel, null, 2));
          if (cycle?.strategyDecision) {
            setLastAgentDecision(cycle.strategyDecision);
          }
          pushTalk(
            200,
            `POST /api/demo/action (buy_intel_x402 · ${data.result.ticker}) -> $0.10 EIP-3009 settled (${cycle?.actions?.length ?? 0} treasury tx)`,
            data.result.settlement?.transaction,
          );
        } else if (action === "simulate_llm_clamp" && data.decision) {
          setLastAgentDecision({ ...data.decision, proposal: data.proposal });
          pushTalk(
            200,
            `POST /api/demo/action (simulate_llm_clamp) -> rejected ${data.proposal?.selectedTicker}, clamped to ${data.decision.selectedTicker ?? "HOLD"} (llmClamped=${data.decision.llmClamped})`,
          );
        } else if (action === "simulate_illegal_reserve_spend" && data.proof) {
          setLastNegativeProof(data.proof);
          pushTalk(
            200,
            `POST /api/demo/action (negative proof) -> ${data.proof.reverted ? `reverted ${data.proof.errorName}` : "no revert"}`,
          );
        } else if (action === "claim_testnet_faucet" && data.txHash) {
          setLastFaucetClaim({
            recipient: data.recipient,
            amountUsdc: data.amountUsdc,
            newBalanceUsdc: data.newBalanceUsdc,
            txHash: data.txHash,
          });
          pushTalk(
            200,
            `POST /api/demo/action (faucet) -> minted ${data.amountUsdc} MockUSDC to ${String(data.recipient).slice(0, 8)}…${String(data.recipient).slice(-6)}`,
            data.txHash,
          );
        } else if (data.record) {
          pushTalk(
            200,
            `POST /api/demo/action (${data.record.action}) -> ${data.record.amount}`,
            data.record.txHash,
          );
        } else if (data.txHash) {
          pushTalk(
            200,
            `POST /api/demo/action (${action}) -> ref price $${data.health?.referencePriceUsdc ?? "?"}`,
            data.txHash,
          );
        }

        await refreshAll();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyAction(null);
      }
    },
    [pushTalk, refreshAll],
  );

  const runJudgeCheck = useCallback(async (id: string) => {
    setChecks((prev) => ({ ...prev, [id]: { status: "running", detail: "Running live check..." } }));
    try {
      if (id === "telemetry") {
        const res = await fetch("/api/telemetry");
        const j = await res.json();
        const ok = res.ok && j.count === 10 && j.tier === "PUBLIC_SUMMARY";
        setChecks((p) => ({
          ...p,
          [id]: {
            status: ok ? "pass" : "fail",
            detail: `${ok ? "PASS" : "FAIL"} · HTTP ${res.status} · tier=${j.tier} · count=${j.count}`,
          },
        }));
      } else if (id === "split") {
        const res = await fetch("/api/telemetry");
        const j = (await res.json()) as { assets?: B20AssetTelemetry[] };
        const sndk = j.assets?.find((a) => a.ticker === "SNDKc");
        const ok = Boolean(sndk && Number(sndk.multiplierFormatted) >= 7.5);
        setChecks((p) => ({
          ...p,
          [id]: {
            status: ok ? "pass" : "fail",
            detail: sndk
              ? `${ok ? "PASS" : "FAIL"} · SNDKc multiplier=${Number(sndk.multiplierFormatted).toFixed(4)}x · implied=$${sndk.impliedSharePriceUsd}`
              : "FAIL · SNDKc not found in telemetry",
          },
        }));
      } else if (id === "x402") {
        const res = await fetch("/api/intel/SNDKc");
        const hasHdr = Boolean(res.headers.get("payment-required"));
        const ok = res.status === 402 && hasHdr;
        setChecks((p) => ({
          ...p,
          [id]: {
            status: ok ? "pass" : "fail",
            detail: `${ok ? "PASS" : "FAIL"} · HTTP ${res.status} · PAYMENT-REQUIRED=${hasHdr}`,
          },
        }));
      } else if (id === "revert") {
        const res = await fetch("/api/demo/action", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "simulate_illegal_reserve_spend", amountUsdc: "10" }),
        });
        const j = await res.json();
        const ok = res.ok && j.proof?.reverted === true && j.proof?.errorName === "ReserveFloorProtected";
        setChecks((p) => ({
          ...p,
          [id]: {
            status: ok ? "pass" : "fail",
            detail: `${ok ? "PASS" : "FAIL"} · reverted=${j.proof?.reverted} · errorName=${j.proof?.errorName ?? "none"}`,
          },
        }));
      } else if (id === "treasury") {
        const res = await fetch("/api/treasury");
        const j = await res.json();
        const ok = res.ok && Boolean(j.treasuryAddress) && Boolean(j.health);
        setChecks((p) => ({
          ...p,
          [id]: {
            status: ok ? "pass" : "fail",
            detail: `${ok ? "PASS" : "FAIL"} · ${j.treasuryAddress} · reserve=${j.health?.operatingReserve}/${j.health?.operatingReserveFloor} · recentTxs=${j.recentEvents?.latestTxHashes?.length ?? 0}`,
          },
        }));
      } else if (id === "agentcard") {
        const res = await fetch("/.well-known/agent.json");
        const j = await res.json();
        const code = typeof j.builderCode === "string" ? j.builderCode : "";
        const ok = res.ok && j.protocol === "x402/v2" && code.length > 0;
        setChecks((p) => ({
          ...p,
          [id]: {
            status: ok ? "pass" : "fail",
            detail: `${ok ? "PASS" : "FAIL"} · protocol=${j.protocol} · builderCode=${code || "missing"}`,
          },
        }));
      } else if (id === "health") {
        const res = await fetch("/api/health");
        const j = await res.json();
        const ok = res.ok && j.network?.telemetryChainId === 8453 && j.network?.executionChainId === 84532;
        setChecks((p) => ({
          ...p,
          [id]: {
            status: ok ? "pass" : "fail",
            detail: `${ok ? "PASS" : "FAIL"} · telemetryChain=${j.network?.telemetryChainId} · executionChain=${j.network?.executionChainId}`,
          },
        }));
      }
    } catch (err) {
      setChecks((p) => ({
        ...p,
        [id]: { status: "fail", detail: `FAIL · ${err instanceof Error ? err.message : String(err)}` },
      }));
    }
  }, []);

  const runAllJudgeChecks = useCallback(async () => {
    for (const c of JUDGE_CHECKS) {
      await runJudgeCheck(c.id);
    }
  }, [runJudgeCheck]);

  const runLiveMainnetCheck = useCallback(async () => {
    setMainnetCheck({ status: "running", detail: "Reading Base Mainnet Chain 8453..." });
    try {
      const res = await fetch("/api/telemetry");
      const j = (await res.json()) as { count?: number; assets?: B20AssetTelemetry[] };
      const nvda = j.assets?.find((a) => a.ticker === "NVDAc");
      const sndk = j.assets?.find((a) => a.ticker === "SNDKc");
      const tsla = j.assets?.find((a) => a.ticker === "TSLAc");
      if (res.ok && nvda && sndk) {
        setMainnetCheck({
          status: "pass",
          detail: `PASS · Chain 8453 multicall (${j.count} assets) · NVDAc=$${nvda.impliedSharePriceUsd} (${Number(nvda.multiplierFormatted).toFixed(4)}x) · SNDKc=$${sndk.impliedSharePriceUsd} (${Number(sndk.multiplierFormatted).toFixed(2)}x split) · TSLAc=$${tsla?.impliedSharePriceUsd ?? "?"}`,
        });
      } else {
        setMainnetCheck({ status: "fail", detail: `FAIL · HTTP ${res.status}` });
      }
    } catch (err) {
      setMainnetCheck({
        status: "fail",
        detail: `FAIL · ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }, []);

  const health = treasury?.health;
  const reserveNum = Number(health?.operatingReserve ?? "0");
  const floorNum = Math.max(1, Number(health?.operatingReserveFloor ?? "10"));
  const floorPct = Math.min(100, Math.round((reserveNum / floorNum) * 100));
  const ltvPct = ((health?.currentLtvBps ?? 0) / 100).toFixed(1);
  const maxLtvPct = ((health?.maxLtvBps ?? 3000) / 100).toFixed(0);
  const treasuryAddr = treasury?.treasuryAddress ?? DEFAULT_TREASURY;
  const usdcAddr = treasury?.usdcAddress ?? DEFAULT_USDC;
  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://spillway-base.vercel.app";
  const curlCmd = `curl -i ${origin}/api/intel/${selectedTicker}`;
  const currentReplay = RECORDED_STEPS[replayIdx];

  return (
    <div>
      {/* Global Testnet Notice */}
      <div className="testnet-strip">
        <span>
          <strong>Base Sepolia Testnet:</strong> MockUSDC &amp; B20SpecToken have no real value;
          B20 prices &amp; splits are read live from Base Mainnet (Chain 8453). Open to all judges
          (Reg S 451 applies on Mainnet 8453).
        </span>
        <a
          href="#judges"
          onClick={(e) => {
            e.preventDefault();
            switchTab("judges");
          }}
        >
          View limits →
        </a>
      </div>

      {/* Coinbase Light Top Navigation (64px) */}
      <header className="top-nav">
        <div className="nav-inner">
          <button type="button" className="wordmark" onClick={() => switchTab("overview")}>
            spillway
          </button>
          <nav className="nav-links" aria-label="Primary">
            {(
              [
                ["overview", "Overview"],
                ["try", "Try it"],
                ["judges", "For judges"],
                ["agents", "Bring your agent"],
                ["mainnet", "How mainnet works"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`nav-tab ${activeTab === id ? "active" : ""}`}
                onClick={() => switchTab(id)}
              >
                {label}
              </button>
            ))}
          </nav>
          <div className="nav-right">
            <span className="badge-pill mono">{treasury?.builderCode ?? "bc_p16u0hwo"}</span>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => switchTab("try")}>
              Try live desk
            </button>
          </div>
        </div>
      </header>

      {/* ==================== TAB 1: OVERVIEW ==================== */}
      {activeTab === "overview" && (
        <div className="tab-panel">
          <section className="band-dark">
            <div className="wrap hero-split">
              <div>
                <h1 className="display-mega">
                  Reserve first.
                  <br />
                  Overflow into stocks.
                </h1>
                <p className="body-lead-dark">
                  Autonomous x402 revenue fills the locked USDC operating floor first. Only overflow
                  capital buys Coinbase B20 tokenized equities — bounded onchain by Chainlink 24h
                  staleness, 1% slippage, and a 30% LTV credit ceiling.
                </p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-hero"
                    onClick={() => switchTab("try")}
                  >
                    Try it, no account
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline-dark btn-hero"
                    onClick={() => switchTab("judges")}
                  >
                    For judges (5-min)
                  </button>
                </div>
              </div>

              {/* Layered Product-UI Card Dark (#16181c) */}
              <div>
                <div className="card-dark">
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginBottom: 24,
                      gap: 12,
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 12, color: "var(--on-dark-soft)", fontWeight: 600 }}>
                        SPILLWAY TREASURY V3 · BASE SEPOLIA
                      </div>
                      <a
                        className="num"
                        style={{ fontSize: 13, color: "var(--on-dark-soft)" }}
                        href={`https://sepolia.basescan.org/address/${treasuryAddr}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {treasuryAddr.slice(0, 10)}…{treasuryAddr.slice(-8)} ↗
                      </a>
                    </div>
                    <span className={`num ${health?.creditFrozen ? "down" : "up"}`} style={{ fontSize: 13 }}>
                      <span className={`live-dot ${health?.creditFrozen ? "down-dot" : ""}`} />
                      {health?.creditFrozen
                        ? "CREDIT FROZEN"
                        : floorPct >= 100
                          ? "OVERFLOW OPEN"
                          : "FILLING FLOOR"}
                    </span>
                  </div>

                  <div className="grid-2" style={{ gap: 14, marginBottom: 14 }}>
                    <div className="card-dark-inner">
                      <div style={{ fontSize: 12, color: "var(--on-dark-soft)" }}>
                        Operating Reserve
                      </div>
                      <div className="num" style={{ fontSize: 24, color: "#fff", marginTop: 4 }}>
                        ${Number(health?.operatingReserve ?? "0").toFixed(2)}
                      </div>
                      <div className="num up" style={{ fontSize: 12, marginTop: 2 }}>
                        {floorPct}% of ${floorNum} floor locked
                      </div>
                    </div>
                    <div className="card-dark-inner">
                      <div style={{ fontSize: 12, color: "var(--on-dark-soft)" }}>
                        B20 Collateral Value
                      </div>
                      <div className="num" style={{ fontSize: 24, color: "#fff", marginTop: 4 }}>
                        ${Number(health?.collateralValueUsdc ?? "0").toFixed(2)}
                      </div>
                      <div style={{ fontSize: 12, color: "var(--on-dark-soft)", marginTop: 2 }}>
                        {treasury?.portfolio?.length ?? 3} registered B20 assets
                      </div>
                    </div>
                  </div>

                  <div
                    className="card-dark-inner"
                    style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}
                  >
                    <div>
                      <div style={{ fontSize: 12, color: "var(--on-dark-soft)" }}>
                        Working-Capital Credit
                      </div>
                      <div className="num" style={{ fontSize: 15, color: "#fff", marginTop: 2 }}>
                        ${Number(health?.debtUsdc ?? "0").toFixed(2)} Debt · {ltvPct}% / {maxLtvPct}% Max LTV
                      </div>
                    </div>
                    <span className="num" style={{ fontSize: 12, color: "#60a5fa" }}>
                      24h Oracle Guard
                    </span>
                  </div>
                </div>

                <div className="hero-float-badge">
                  <span style={{ color: "var(--on-dark-soft)" }}>
                    Paid x402 Intel (<span className="num" style={{ color: "#fff" }}>$0.10 USDC</span>)
                  </span>
                  <span className="num up">MACHINE GATE · FULL-PAYLOAD EIP-191</span>
                </div>
              </div>
            </div>

            {/* Live Base Mainnet B20 Marquee Ticker Tape */}
            <div className="ticker-bar" aria-label="Live Base Mainnet B20 prices">
              {assets.length > 0 ? (
                <div className="ticker-track">
                  {[0, 1].map((dup) => (
                    <div key={dup} className="ticker-group" aria-hidden={dup === 1}>
                      <span style={{ color: "var(--on-dark-soft)", fontWeight: 600 }}>
                        BASE B20 LIVE
                      </span>
                      {assets.map((a) => (
                        <span key={`${dup}-${a.ticker}`} className="ticker-item">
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
                  ))}
                </div>
              ) : (
                <div className="ticker-group" style={{ paddingLeft: 24, color: "var(--on-dark-soft)" }}>
                  Loading 10 live Base Mainnet B20 feeds…
                </div>
              )}
            </div>
          </section>

          {/* Band 2: White — Verified Recorded Execution Sequence */}
          <section className="band-white">
            <div className="wrap">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "end",
                  flexWrap: "wrap",
                  gap: 16,
                  marginBottom: 28,
                }}
              >
                <h2 className="display-lg" style={{ marginBottom: 0 }}>
                  Recorded end-to-end on Base Sepolia.
                </h2>
                <button
                  type="button"
                  className="btn btn-secondary-light"
                  onClick={() => setReplayIdx((i) => (i + 1) % RECORDED_STEPS.length)}
                >
                  Next step →
                </button>
              </div>

              <div className="grid-4">
                {RECORDED_STEPS.map((step, i) => (
                  <button
                    key={step.kicker}
                    type="button"
                    className={`step-card ${replayIdx === i ? "active" : ""}`}
                    onClick={() => setReplayIdx(i)}
                  >
                    <div className="caption num" style={{ color: "var(--primary)", marginBottom: 8 }}>
                      {step.kicker}
                    </div>
                    <div className="title-md">{step.title}</div>
                    <div className="caption">{step.short}</div>
                  </button>
                ))}
              </div>

              <div
                className="card-soft-inner num"
                style={{
                  marginTop: 18,
                  fontSize: 13,
                  display: "flex",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 12,
                }}
              >
                <span>{currentReplay.detail}</span>
                <a href={currentReplay.txUrl} target="_blank" rel="noreferrer">
                  {currentReplay.txLabel} ↗
                </a>
              </div>
            </div>
          </section>

          {/* Band 3: Soft Gray — Live Base Mainnet B20 Markets */}
          <section className="band-soft">
            <div className="wrap">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "end",
                  flexWrap: "wrap",
                  gap: 16,
                  marginBottom: 24,
                }}
              >
                <div>
                  <h2 className="display-lg" style={{ marginBottom: 6 }}>
                    Live Base Mainnet B20 markets.
                  </h2>
                  <p className="caption" style={{ margin: 0 }}>
                    Read directly from Coinbase B20 precompiles and Chainlink NAV feeds on Chain 8453.
                  </p>
                </div>
                <button type="button" className="btn btn-primary" onClick={() => switchTab("try")}>
                  Buy $0.10 signed intel
                </button>
              </div>

              <div className="card-light" style={{ padding: "8px 0", overflowX: "auto" }}>
                <table className="asset-table">
                  <thead>
                    <tr>
                      <th>Asset</th>
                      <th>Implied Share Price</th>
                      <th>uiMultiplier()</th>
                      <th>Oracle Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading && assets.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="caption">
                          Loading 10 live Base Mainnet B20 precompiles…
                        </td>
                      </tr>
                    ) : (
                      assets.map((a) => (
                        <tr key={a.ticker}>
                          <td>
                            <div className="asset-cell">
                              <span className="asset-circle">{a.ticker.slice(0, 2)}</span>
                              <div>
                                <strong>{a.company}</strong>{" "}
                                <span className="caption mono">{a.ticker}</span>
                              </div>
                            </div>
                          </td>
                          <td className="num">${a.impliedSharePriceUsd}</td>
                          <td className="num">
                            {Number(a.multiplierFormatted).toFixed(4)}x
                            {a.corporateActionDetected ? " · split" : ""}
                          </td>
                          <td className={`num ${a.navStatus === "LIVE" ? "up" : "down"}`}>
                            {a.navStatus}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="btn btn-secondary-light btn-sm"
                              onClick={() => {
                                setSelectedTicker(a.ticker);
                                switchTab("try");
                              }}
                            >
                              Inspect in desk
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* ==================== TAB 2: TRY IT (NO ACCOUNT) ==================== */}
      {activeTab === "try" && (
        <div className="tab-panel">
          <section className="band-white" style={{ padding: "56px 0 36px" }}>
            <div className="wrap">
              <div className="caption" style={{ marginBottom: 10 }}>
                Spillway / Try it, no account
              </div>
              <h1 className="display-xl">Try the live treasury with no account.</h1>
              <p className="body-lead">
                Execute real Base Sepolia transactions using our funded demo payer, or claim 10
                gasless MockUSDC to your own wallet to test x402 directly.
              </p>
            </div>
          </section>

          <section className="band-soft" style={{ padding: "48px 0 72px" }}>
            <div className="wrap">
              {actionError && (
                <div className="alert-box" role="alert">
                  <strong>Action notice:</strong> {actionError}
                </div>
              )}
              {treasuryErr && (
                <div className="alert-box" role="alert">
                  <strong>Treasury read notice:</strong> {treasuryErr}
                </div>
              )}

              <div className="desk-split">
                {/* Left: Live Waterfall + Portfolio + "This tab talked to" */}
                <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
                  <div className="card-light">
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        marginBottom: 18,
                        gap: 12,
                      }}
                    >
                      <h2 className="title-md" style={{ margin: 0 }}>
                        SpillwayTreasury Waterfall
                      </h2>
                      <span className={`num ${health?.creditFrozen ? "down" : "up"}`} style={{ fontSize: 13 }}>
                        <span className={`live-dot ${health?.creditFrozen ? "down-dot" : ""}`} />
                        {health?.creditFrozen
                          ? `CREDIT FROZEN · LTV ${ltvPct}%`
                          : floorPct >= 100
                            ? `OVERFLOW OPEN · LTV ${ltvPct}%`
                            : `FILLING RESERVE FLOOR (${floorPct}%)`}
                      </span>
                    </div>

                    <div className="grid-3">
                      <div className="card-soft-inner">
                        <div className="caption">Operating Reserve</div>
                        <div className="num" style={{ fontSize: 20, marginTop: 4 }}>
                          ${Number(health?.operatingReserve ?? "0").toFixed(2)} / ${floorNum}
                        </div>
                      </div>
                      <div className="card-soft-inner">
                        <div className="caption">B20 Collateral</div>
                        <div className="num" style={{ fontSize: 20, marginTop: 4 }}>
                          ${Number(health?.collateralValueUsdc ?? "0").toFixed(2)}
                        </div>
                      </div>
                      <div className="card-soft-inner">
                        <div className="caption">Debt / Max LTV</div>
                        <div className="num" style={{ fontSize: 20, marginTop: 4 }}>
                          ${Number(health?.debtUsdc ?? "0").toFixed(2)} ({ltvPct}%)
                        </div>
                      </div>
                    </div>

                    <div style={{ marginTop: 18 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                        <span className="caption">Operating reserve floor lock</span>
                        <span className="num">{floorPct}%</span>
                      </div>
                      <div className="bar-track">
                        <div
                          className={`bar-fill ${health?.creditFrozen ? "down-bar" : ""}`}
                          style={{ width: `${floorPct}%` }}
                        />
                      </div>
                    </div>

                    {treasury?.portfolio && treasury.portfolio.length > 0 && (
                      <div style={{ marginTop: 20, paddingTop: 16, borderTop: "1px solid var(--hairline-soft)" }}>
                        <div className="caption" style={{ marginBottom: 10 }}>
                          Registered B20 Vault Holdings (Base Sepolia v3)
                        </div>
                        <div className="grid-3">
                          {treasury.portfolio.map((p) => (
                            <div key={p.asset} className="card-soft-inner">
                              <div className="mono" style={{ fontSize: 13, fontWeight: 600 }}>
                                {p.symbol}
                              </div>
                              <div className="num" style={{ fontSize: 15, marginTop: 4 }}>
                                {Number(p.uiShares).toFixed(4)} sh
                              </div>
                              <div className="caption num">${Number(p.collateralValueUsdc).toFixed(2)}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Live Agent Decision Trace (populated on x402 buy or LLM clamp simulation) */}
                  {lastAgentDecision && (
                    <div className="card-light">
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          flexWrap: "wrap",
                          gap: 8,
                          marginBottom: 14,
                        }}
                      >
                        <h2 className="title-md" style={{ margin: 0 }}>
                          Live Agent Decision Trace
                        </h2>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <span className="badge-pill mono">{lastAgentDecision.mode}</span>
                          <span className="badge-pill mono">{lastAgentDecision.regime}</span>
                          {lastAgentDecision.llmClamped && (
                            <span className="badge-pill mono down">llmClamped: true</span>
                          )}
                        </div>
                      </div>

                      {lastAgentDecision.proposal && (
                        <div className="card-soft-inner" style={{ marginBottom: 12 }}>
                          <div className="caption down" style={{ fontWeight: 600 }}>
                            Unbounded LLM Proposal (Intercepted)
                          </div>
                          <div className="mono" style={{ fontSize: 12.5, marginTop: 4 }}>
                            ticker={lastAgentDecision.proposal.selectedTicker} · sizing=
                            {lastAgentDecision.proposal.allocationBps / 100}% — &ldquo;
                            {lastAgentDecision.proposal.thesis}&rdquo;
                          </div>
                        </div>
                      )}

                      <div className="grid-3" style={{ gap: 12, marginBottom: 12 }}>
                        <div className="card-soft-inner">
                          <div className="caption">Selected Asset</div>
                          <div className="num" style={{ fontSize: 16, marginTop: 2 }}>
                            {lastAgentDecision.selectedTicker ?? "HOLD USDC"}
                          </div>
                        </div>
                        <div className="card-soft-inner">
                          <div className="caption">Clamped Allocation</div>
                          <div className="num" style={{ fontSize: 16, marginTop: 2 }}>
                            {lastAgentDecision.allocationBps / 100}% (${lastAgentDecision.plannedSpendUsdc})
                          </div>
                        </div>
                        <div className="card-soft-inner">
                          <div className="caption">Retained Buffer</div>
                          <div className="num" style={{ fontSize: 16, marginTop: 2 }}>
                            ${lastAgentDecision.retainedBufferUsdc}
                          </div>
                        </div>
                      </div>

                      <div className="caption" style={{ color: "var(--ink)" }}>
                        <strong>Rationale:</strong> {lastAgentDecision.rationale}
                      </div>

                      {lastAgentDecision.rankings && lastAgentDecision.rankings.length > 0 && (
                        <div
                          style={{
                            marginTop: 12,
                            paddingTop: 12,
                            borderTop: "1px solid var(--hairline-soft)",
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 8,
                          }}
                        >
                          {lastAgentDecision.rankings.slice(0, 5).map((r) => (
                            <span key={r.ticker} className="badge-pill mono">
                              {r.ticker} · {r.compositeScore}/100 ({r.navStatus})
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Antibody-style "This tab talked to" Live Audit Log */}
                  <div className="card-light">
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        marginBottom: 14,
                      }}
                    >
                      <h2 className="title-md" style={{ margin: 0 }}>
                        This tab talked to
                      </h2>
                      <span className="badge-pill num">{talkLog.length} calls</span>
                    </div>
                    <div
                      className="mono"
                      style={{
                        fontSize: 12.5,
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                        color: "var(--body)",
                      }}
                    >
                      {talkLog.map((entry) => (
                        <div key={entry.id}>
                          <span className={entry.status >= 400 ? "down" : "up"}>{entry.status}</span>{" "}
                          {entry.summary}{" "}
                          {entry.txHash && (
                            <a
                              href={`https://sepolia.basescan.org/tx/${entry.txHash}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {entry.txHash.slice(0, 10)}…{entry.txHash.slice(-6)} ↗
                            </a>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  {lastIntelJson && (
                    <div className="card-light">
                      <h3 className="title-md">Buyer Intelligence Payload (Received via x402)</h3>
                      <pre className="code-box" style={{ maxHeight: 320 }}>
                        {lastIntelJson}
                      </pre>
                    </div>
                  )}
                </div>

                {/* Right: 1-Click Control Ticket + Gasless Faucet */}
                <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
                  <div className="card-light">
                    <h3 className="title-md" style={{ marginBottom: 14 }}>
                      1-Click Demo Actions (No Wallet)
                    </h3>
                    <div style={{ marginBottom: 14 }}>
                      <label className="caption" htmlFor="ticker-sel" style={{ display: "block", marginBottom: 6 }}>
                        Target B20 Intelligence Asset
                      </label>
                      <select
                        id="ticker-sel"
                        className="select-input"
                        value={selectedTicker}
                        onChange={(e) => setSelectedTicker(e.target.value)}
                      >
                        {(assets.length > 0 ? assets : [{ ticker: "NVDAc", company: "NVIDIA" }]).map(
                          (a) => (
                            <option key={a.ticker} value={a.ticker}>
                              {a.ticker} — {a.company}
                            </option>
                          ),
                        )}
                      </select>
                    </div>

                    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        style={{ width: "100%" }}
                        disabled={busyAction !== null}
                        onClick={() => handleRunAction("buy_intel_x402", { ticker: selectedTicker })}
                      >
                        {busyAction === "buy_intel_x402"
                          ? "Settling EIP-3009 x402…"
                          : `Buy ${selectedTicker} Intel via x402 ($0.10)`}
                      </button>

                      <div className="grid-2" style={{ gap: 10 }}>
                        <button
                          type="button"
                          className="btn btn-secondary-light"
                          disabled={busyAction !== null}
                          onClick={() => handleRunAction("spend_operating_cost", { amountUsdc: "0.25" })}
                        >
                          {busyAction === "spend_operating_cost" ? "Paying…" : "Pay Server ($0.25)"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary-light"
                          disabled={busyAction !== null}
                          onClick={() => handleRunAction("draw_working_capital")}
                        >
                          {busyAction === "draw_working_capital" ? "Drawing…" : "Draw Credit"}
                        </button>
                      </div>

                      <div className="grid-2" style={{ gap: 10 }}>
                        <button
                          type="button"
                          className="btn btn-outline-light"
                          style={{ color: "var(--semantic-down)" }}
                          disabled={busyAction !== null}
                          onClick={() => handleRunAction("crash_collateral_price")}
                        >
                          {busyAction === "crash_collateral_price" ? "Crashing…" : "Crash -40%"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-outline-light"
                          disabled={busyAction !== null}
                          onClick={() => handleRunAction("reset_demo_state")}
                        >
                          {busyAction === "reset_demo_state" ? "Syncing…" : "Reset / Sync Oracle"}
                        </button>
                      </div>

                      <button
                        type="button"
                        className="btn btn-outline-light"
                        style={{ width: "100%", color: "var(--semantic-down)" }}
                        disabled={busyAction !== null}
                        onClick={() =>
                          handleRunAction("simulate_illegal_reserve_spend", { amountUsdc: "10" })
                        }
                      >
                        {busyAction === "simulate_illegal_reserve_spend"
                          ? "Simulating Revert…"
                          : "Negative Proof: Illegal Reserve Spend"}
                      </button>

                      <button
                        type="button"
                        className="btn btn-secondary-light"
                        style={{ width: "100%" }}
                        disabled={busyAction !== null}
                        onClick={() => handleRunAction("simulate_llm_clamp")}
                      >
                        {busyAction === "simulate_llm_clamp"
                          ? "Testing Clamp Guard…"
                          : "Test LLM Clamp Guard (Hallucination Proof)"}
                      </button>
                    </div>

                    {lastNegativeProof && (
                      <div className="claim-out">
                        <strong className={lastNegativeProof.reverted ? "up" : "down"}>
                          {lastNegativeProof.reverted
                            ? "Onchain Revert Verified:"
                            : "Simulation Result (No Revert):"}
                        </strong>{" "}
                        <code>{lastNegativeProof.errorName}</code>
                        <div className="caption" style={{ marginTop: 4 }}>
                          {lastNegativeProof.rawMessage}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Gasless MockUSDC Faucet */}
                  <div className="card-light">
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        marginBottom: 8,
                      }}
                    >
                      <h3 className="title-md" style={{ margin: 0 }}>
                        Testnet MockUSDC Faucet
                      </h3>
                      <a
                        className="caption mono"
                        href={`https://sepolia.basescan.org/address/${usdcAddr}#writeContract`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        claimFaucet() ↗
                      </a>
                    </div>
                    <p className="caption" style={{ margin: "0 0 14px" }}>
                      Mint 10 MockUSDC gaslessly to your Base Sepolia wallet (enough for 100 x402
                      calls).
                    </p>
                    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      <input
                        type="text"
                        className="text-input"
                        placeholder="0x… Base Sepolia wallet address"
                        value={faucetAddr}
                        onChange={(e) => setFaucetAddr(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn btn-primary"
                        style={{ width: "100%" }}
                        disabled={busyAction !== null || faucetAddr.trim().length < 42}
                        onClick={() =>
                          handleRunAction("claim_testnet_faucet", { recipient: faucetAddr.trim() })
                        }
                      >
                        {busyAction === "claim_testnet_faucet"
                          ? "Minting 10 MockUSDC…"
                          : "Claim 10 MockUSDC (Gasless)"}
                      </button>
                    </div>
                    {lastFaucetClaim && (
                      <div className="claim-out up">
                        Sent {lastFaucetClaim.amountUsdc} MockUSDC (bal:{" "}
                        {lastFaucetClaim.newBalanceUsdc} USDC) ·{" "}
                        <a
                          href={`https://sepolia.basescan.org/tx/${lastFaucetClaim.txHash}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {lastFaucetClaim.txHash.slice(0, 10)}…{lastFaucetClaim.txHash.slice(-6)} ↗
                        </a>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* ==================== TAB 3: FOR JUDGES ==================== */}
      {activeTab === "judges" && (
        <div className="tab-panel">
          <section className="band-white" style={{ padding: "56px 0 40px" }}>
            <div className="wrap">
              <div className="caption" style={{ marginBottom: 10 }}>
                Spillway / For judges
              </div>
              <h1 className="display-xl">Verify every claim in 5 minutes.</h1>
              <p className="body-lead">
                Run live checks directly in your browser against Base Mainnet (Chain 8453) and Base
                Sepolia v3 (Chain 84532), inspect BaseScan proofs, and review our explicit limits.
              </p>
              <div className="grid-4" style={{ marginTop: 24 }}>
                <div className="card-soft-inner">
                  <div className="caption num" style={{ color: "var(--primary)" }}>
                    01 · 30 SEC
                  </div>
                  <div className="title-md" style={{ marginTop: 6 }}>
                    Recorded replay
                  </div>
                  <div className="caption">Inspect 4 verified Sepolia v3 txs on Overview.</div>
                </div>
                <div className="card-soft-inner">
                  <div className="caption num" style={{ color: "var(--primary)" }}>
                    02 · 90 SEC
                  </div>
                  <div className="title-md" style={{ marginTop: 6 }}>
                    Run every check
                  </div>
                  <div className="caption">1-click live verification of all 7 claims below.</div>
                </div>
                <div className="card-soft-inner">
                  <div className="caption num" style={{ color: "var(--primary)" }}>
                    03 · 90 SEC
                  </div>
                  <div className="title-md" style={{ marginTop: 6 }}>
                    Try it, no account
                  </div>
                  <div className="caption">Test $0.10 x402, -40% crash, or gasless faucet.</div>
                </div>
                <div className="card-soft-inner">
                  <div className="caption num" style={{ color: "var(--primary)" }}>
                    04 · 60 SEC
                  </div>
                  <div className="title-md" style={{ marginTop: 6 }}>
                    Read Limits
                  </div>
                  <div className="caption">Review testnet boundaries &amp; Mainnet checklist.</div>
                </div>
              </div>
            </div>
          </section>

          <section className="band-soft" style={{ padding: "56px 0" }}>
            <div className="wrap">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 16,
                  marginBottom: 24,
                }}
              >
                <div>
                  <h2 className="title-lg" style={{ margin: 0 }}>
                    Live claim checks ({JUDGE_CHECKS.length})
                  </h2>
                  <div className="caption">
                    Every button queries live production APIs and onchain state right now.
                  </div>
                </div>
                <button type="button" className="btn btn-primary" onClick={() => void runAllJudgeChecks()}>
                  Run every check ({JUDGE_CHECKS.length})
                </button>
              </div>

              <div className="grid-2">
                {JUDGE_CHECKS.map((item) => {
                  const res = checks[item.id];
                  return (
                    <div key={item.id} className="card-light" style={{ padding: 24 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                        <div>
                          <div className="title-md">{item.title}</div>
                          <div className="caption">{item.desc}</div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-secondary-light btn-sm"
                          disabled={res?.status === "running"}
                          onClick={() => void runJudgeCheck(item.id)}
                        >
                          {res?.status === "running" ? "…" : "Check"}
                        </button>
                      </div>
                      {res && res.status !== "idle" && (
                        <div className={`claim-out ${res.status === "pass" ? "up" : res.status === "fail" ? "down" : ""}`}>
                          {res.detail}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </section>

          <section className="band-white" style={{ padding: "56px 0" }}>
            <div className="wrap">
              <h2 className="title-lg">What this does not show &amp; Limits</h2>
              <div className="grid-2" style={{ marginTop: 20 }}>
                <div className="card-light">
                  <h3 className="title-md">Testnet Scope &amp; Reference x402 Revenue</h3>
                  <p className="caption" style={{ margin: 0 }}>
                    Execution runs on Base Sepolia mocks (<code>MockUSDC</code>,{" "}
                    <code>B20SpecToken</code>, <code>ChainlinkNavFeedMock</code>,{" "}
                    <code>RfqLiquidityVenue</code>). Smart contracts are experimental and unaudited,
                    and the `$0.10` x402 intel endpoint is a reference revenue adapter for this
                    hackathon—<code>SpillwayTreasury.sol</code> is revenue-agnostic and can route
                    USDC from any agent earning source (trading PnL, arbitrage, or paid services)
                    through the same reserve-first and B20 overflow rail.
                  </p>
                </div>
                <div className="card-light">
                  <h3 className="title-md">24h+ Weekend Oracle Freeze</h3>
                  <p className="caption" style={{ margin: 0 }}>
                    When Chainlink equity NAV stops updating for &gt; 24 hours over weekends and
                    market holidays (<code>maxOracleDelay = 86,400s</code>),{" "}
                    <code>SpillwayTreasury.sol</code> intentionally freezes B20 buys, new credit
                    draws, and deleveraging onchain (<code>StaleOraclePrice</code>) — which is why
                    locking the USDC <code>operatingReserve</code> floor first is mandatory.
                  </p>
                </div>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* ==================== TAB 4: BRING YOUR AGENT ==================== */}
      {activeTab === "agents" && (
        <div className="tab-panel">
          <section className="band-white" style={{ padding: "56px 0 40px" }}>
            <div className="wrap">
              <div className="caption" style={{ marginBottom: 10 }}>
                Spillway / Bring your agent
              </div>
              <h1 className="display-xl">Plug any AI agent into Spillway.</h1>
              <p className="body-lead">
                External agents buy $0.10 full-payload EIP-191 signed B20 intelligence via x402,
                while any OpenAI-compatible LLM advisor is hard-clamped by Solidity invariants.
              </p>

              <div className="grid-2" style={{ marginTop: 24 }}>
                <div className="card-light">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span className="badge-pill">01 · EXTERNAL BUYER AGENT (X402)</span>
                    <button
                      type="button"
                      className="btn btn-secondary-light btn-sm"
                      onClick={() => {
                        void navigator.clipboard.writeText(curlCmd);
                        setCopiedCmd(true);
                        setTimeout(() => setCopiedCmd(false), 1500);
                      }}
                    >
                      {copiedCmd ? "Copied" : "Copy curl"}
                    </button>
                  </div>
                  <h3 className="title-md" style={{ marginTop: 14 }}>
                    Probe HTTP 402 &amp; verify full-payload EIP-191
                  </h3>
                  <pre className="code-box">{`# 1. Claim 10 MockUSDC gasless in "Try it" tab (or MockUSDC.claimFaucet())
# 2. Request paid execution intel:
${curlCmd}
# -> HTTP 402 PAYMENT-REQUIRED (amount: 100000 = $0.10 USDC)
# 3. Verify signature + expiresAt via verifyIntelAttestation(body)`}</pre>
                </div>

                <div className="card-light">
                  <span className="badge-pill">02 · TREASURY LLM ADVISOR</span>
                  <h3 className="title-md" style={{ marginTop: 14 }}>
                    Verified live run (llm-clamped-v2 → NVDAc)
                  </h3>
                  <pre className="code-box">{`STRATEGIST_LLM_BASE_URL=https://api.openai.com/v1 \\
STRATEGIST_LLM_API_KEY=<your-key> \\
STRATEGIST_LLM_MODEL=gpt-4o-mini \\
npm run demo:ai

# Live Sepolia v3 BaseScan proof:
# x402:   0x72920adbe367a937b92ad4b8bd3618f59fe03248610fd761f18be844552c17b7
# invest: 0x8b4a2ebb59d470b3b0ac9333f08594397d41dabb8a168762cb0bc3ca2e9b4d57`}</pre>
                </div>
              </div>
            </div>
          </section>

          <section className="band-soft" style={{ padding: "56px 0" }}>
            <div className="wrap">
              <h2 className="title-lg">Onchain containment</h2>
              <div className="card-light" style={{ padding: "8px 0", marginTop: 20, overflowX: "auto" }}>
                <table className="asset-table">
                  <thead>
                    <tr>
                      <th>Failure mode / LLM hallucination</th>
                      <th>Software clamp (strategist.ts)</th>
                      <th>Hard EVM invariant (SpillwayTreasury.sol)</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>Tries to spend compute reserve on stocks</td>
                      <td className="caption">Only allocates from investableSurplus</td>
                      <td className="mono down">ReserveFloorProtected</td>
                    </tr>
                    <tr>
                      <td>Proposes 100% sizing during off-hours or pause</td>
                      <td className="caption">Clamps to 40% / 0% (llmClamped: true)</td>
                      <td className="mono down">B20TokenPaused / StaleOraclePrice</td>
                    </tr>
                    <tr>
                      <td>Market telemetry RPC outage</td>
                      <td className="caption">Fail-closed (HALT_DEFENSIVE, 0 spend)</td>
                      <td className="mono down">StaleOraclePrice / InvalidOracleRound</td>
                    </tr>
                    <tr>
                      <td>Accepts toxic venue quote (&gt;1% slip)</td>
                      <td className="caption">50 bps minRawOut signed in attestation</td>
                      <td className="mono down">ExcessiveVenueSlippage</td>
                    </tr>
                    <tr>
                      <td>Over-borrows working capital above 30% LTV</td>
                      <td className="caption">Strict headroom calculation</td>
                      <td className="mono down">CollateralLtvExceeded</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* ==================== TAB 5: HOW MAINNET WORKS ==================== */}
      {activeTab === "mainnet" && (
        <div className="tab-panel">
          <section className="band-white" style={{ padding: "56px 0 40px" }}>
            <div className="wrap">
              <div className="caption" style={{ marginBottom: 10 }}>
                Spillway / How mainnet works
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
                <span className="badge-pill">Base Mainnet live reads (8453)</span>
                <span className="badge-pill">Sepolia execution (84532)</span>
                <span className="badge-pill">0 mainnet funds at risk</span>
              </div>
              <h1 className="display-xl">How mainnet works — and what changes.</h1>
              <p className="body-lead">
                Spillway reads live Base Mainnet B20 precompiles and Chainlink NAV today while
                keeping execution safely on Base Sepolia. Below is the exact 5-step upgrade path to
                Base Mainnet production.
              </p>

              <div className="card-light" style={{ marginTop: 24 }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 12,
                  }}
                >
                  <div>
                    <div className="caption">LIVE BASE MAINNET PRIMITIVE CHECK (CHAIN 8453)</div>
                    <h3 className="title-md" style={{ margin: "4px 0 0" }}>
                      10 Coinbase B20 Precompiles + PolicyRegistry 0x8453…0002
                    </h3>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={mainnetCheck.status === "running"}
                    onClick={() => void runLiveMainnetCheck()}
                  >
                    {mainnetCheck.status === "running" ? "Reading…" : "Read Base Mainnet now"}
                  </button>
                </div>
                {mainnetCheck.status !== "idle" && (
                  <div className={`claim-out ${mainnetCheck.status === "pass" ? "up" : "down"}`}>
                    {mainnetCheck.detail}
                  </div>
                )}
              </div>
            </div>
          </section>

          <section className="band-soft" style={{ padding: "56px 0" }}>
            <div className="wrap">
              <h2 className="title-lg">What stays the same vs. what changes</h2>
              <div className="card-light" style={{ padding: "8px 0", marginTop: 20, overflowX: "auto" }}>
                <table className="asset-table">
                  <thead>
                    <tr>
                      <th>Component</th>
                      <th>Hackathon Testnet (Today)</th>
                      <th>Base Mainnet Production</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>
                        <strong>B20 &amp; Chainlink</strong>
                      </td>
                      <td className="caption">Mainnet live reads; Sepolia mocks for execution</td>
                      <td className="caption">
                        Native B20 precompiles (0xb200…) + Base L2 Sequencer Uptime Feed (1h grace)
                      </td>
                    </tr>
                    <tr>
                      <td>
                        <strong>Execution Venue</strong>
                      </td>
                      <td className="caption">RfqLiquidityVenue (15 bps, IB20ExecutionVenue)</td>
                      <td className="caption">
                        Aerodrome / Uniswap v4 adapter implementing IB20ExecutionVenue + pool-depth
                        telemetry
                      </td>
                    </tr>
                    <tr>
                      <td>
                        <strong>Opex &amp; Custody</strong>
                      </td>
                      <td className="caption">Operator billing wallet + hot EOA env keys</td>
                      <td className="caption">
                        Onchain vendorWhitelist + dailyOpexLimit + KMS/HSM + Gnosis Safe multisig
                      </td>
                    </tr>
                    <tr>
                      <td>
                        <strong>Lender Controls</strong>
                      </td>
                      <td className="caption">onlyOwner registerAsset + freeze self-liquidation</td>
                      <td className="caption">
                        Lender co-approval / timelock on registerAsset + liquidation close-factor cap
                      </td>
                    </tr>
                    <tr>
                      <td>
                        <strong>Jurisdiction &amp; Audit</strong>
                      </td>
                      <td className="caption">Testnet demo open to all judges; 24/24 tests</td>
                      <td className="caption">
                        Mainnet Chain 8453 enforces Reg S 451 + independent third-party audit
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* Coinbase Light Closing Footer */}
      <footer className="footer-light">
        <div className="wrap">
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 16,
              paddingBottom: 24,
              borderBottom: "1px solid var(--hairline-soft)",
            }}
          >
            <button type="button" className="wordmark" onClick={() => switchTab("overview")}>
              spillway
            </button>
            <div style={{ display: "flex", gap: 20, flexWrap: "wrap" }}>
              <a href={GITHUB_URL} target="_blank" rel="noreferrer">
                GitHub (MIT)
              </a>
              <a href="/.well-known/agent.json" target="_blank" rel="noreferrer">
                A2A Agent Card
              </a>
              <a
                href={`https://sepolia.basescan.org/address/${treasuryAddr}`}
                target="_blank"
                rel="noreferrer"
              >
                BaseScan Sepolia v3
              </a>
            </div>
          </div>
          <p className="caption" style={{ margin: "20px 0 0" }}>
            <strong>Risk &amp; Regulatory Disclaimer:</strong> Spillway smart contracts deployed on
            Base Sepolia are experimental, unaudited, and provided strictly for hackathon
            demonstration and research purposes. Informational telemetry and machine treasury gate
            signals only — not financial, legal, or investment advice. Coinbase Tokenized Stocks on
            Base mainnet are offered under Regulation S exclusively to eligible non-US persons and
            confer zero shareholder voting rights; Base Mainnet (8453) enforces HTTP 451 for US
            execution while the Base Sepolia mock-token demo remains open to all judges. Released
            under the MIT License.
          </p>
        </div>
      </footer>
    </div>
  );
}
