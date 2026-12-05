import { formatUnits, type Address } from "viem";
import type { B20TelemetryRecord, NavStatus } from "../b20/telemetry.js";

export type StrategyRegime =
  | "AGGRESSIVE_ACCUMULATE"
  | "MEASURED_ACCUMULATE"
  | "CAUTION_OFF_HOURS"
  | "HALT_DEFENSIVE";

export interface ScoredB20Candidate {
  ticker: string;
  company: string;
  compositeScore: number;
  freshnessScore: number;
  liquidityDepthScore: number;
  safetyScore: number;
  headroomScore: number;
  navStatus: NavStatus;
  navAgeSeconds: number;
  isTransfersPaused: boolean;
  impliedSharePriceUsd: string;
  marketCapUsd: string;
  corporateActionDetected: boolean;
}

export interface RegisteredVaultAsset {
  asset: Address;
  oracle: Address;
  symbol: string;
  rawBalanceRaw: bigint;
  uiSharesRaw: bigint;
  collateralValueUsdcRaw: bigint;
  impliedSharePriceUsdcRaw: bigint;
  oracleUpdatedAt: number;
  oracleStale: boolean;
  multiplierStale: boolean;
  paused: boolean;
}

export interface LlmAdvisorProposal {
  selectedTicker: string;
  allocationBps: number;
  thesis: string;
}

export type LlmStrategyAdvisor = (input: {
  universe: ScoredB20Candidate[];
  registeredTickers: string[];
  currentLtvBps: number;
  investableSurplusUsdc: string;
}) => Promise<LlmAdvisorProposal | null>;

export interface StrategyDecisionSerialized {
  mode: "quant-v2" | "llm-clamped-v2";
  regime: StrategyRegime;
  selectedTicker: string | null;
  selectedB20Address: Address | null;
  preferredMainnetTicker: string | null;
  allocationBps: number;
  plannedSpendUsdc: string;
  retainedBufferUsdc: string;
  rationale: string;
  rankings: ScoredB20Candidate[];
  llmClamped: boolean;
}

export interface StrategyDecision extends StrategyDecisionSerialized {
  plannedSpendUsdcRaw: bigint;
}

export function serializeStrategyDecision(d: StrategyDecision): StrategyDecisionSerialized {
  return {
    mode: d.mode,
    regime: d.regime,
    selectedTicker: d.selectedTicker,
    selectedB20Address: d.selectedB20Address,
    preferredMainnetTicker: d.preferredMainnetTicker,
    allocationBps: d.allocationBps,
    plannedSpendUsdc: d.plannedSpendUsdc,
    retainedBufferUsdc: d.retainedBufferUsdc,
    rationale: d.rationale,
    rankings: d.rankings,
    llmClamped: d.llmClamped,
  };
}

export function scoreB20Universe(
  universe: readonly B20TelemetryRecord[],
  currentLtvBps: number,
): ScoredB20Candidate[] {
  const headroomScore = currentLtvBps >= 2500 ? 2 : currentLtvBps >= 1500 ? 6 : 10;

  return universe
    .map((asset) => {
      let freshnessScore = 0;
      if (asset.navStatus === "LIVE") {
        // Continuous gradient 32..40 across the 0..3600s LIVE window so fresher Chainlink rounds rank higher
        const clampedLiveAge = Math.min(3600, Math.max(0, asset.navAgeSeconds));
        freshnessScore = 40 - Math.floor(clampedLiveAge / 450);
      } else if (asset.navStatus === "OFF_HOURS_HOLD") {
        const clampedAge = Math.min(86_400, Math.max(3600, asset.navAgeSeconds));
        const ratio = (86_400 - clampedAge) / (86_400 - 3600);
        freshnessScore = Math.round(10 + ratio * 14);
      }

      const mcap = Number(asset.marketCapUsd);
      const liquidityDepthScore =
        Number.isFinite(mcap) && mcap > 0
          ? Math.min(30, Math.max(5, Math.round(Math.log10(Math.max(1, mcap)) * 4.2)))
          : 5;

      // Historical split-adjusted multipliers (e.g. SNDKc 8x) are normal B20 state once synced; only pause penalizes safety
      const safetyScore = asset.isTransfersPaused ? 0 : 20;
      const compositeScore = asset.isTransfersPaused
        ? 0
        : freshnessScore + liquidityDepthScore + safetyScore + headroomScore;

      return {
        ticker: asset.ticker,
        company: asset.company,
        compositeScore,
        freshnessScore,
        liquidityDepthScore,
        safetyScore,
        headroomScore,
        navStatus: asset.navStatus,
        navAgeSeconds: asset.navAgeSeconds,
        isTransfersPaused: asset.isTransfersPaused,
        impliedSharePriceUsd: asset.impliedSharePriceUsd,
        marketCapUsd: asset.marketCapUsd,
        corporateActionDetected: asset.corporateActionDetected,
      };
    })
    .sort((a, b) => b.compositeScore - a.compositeScore || a.ticker.localeCompare(b.ticker));
}

export function classifyRegime(
  candidate: ScoredB20Candidate | null,
  currentLtvBps: number,
  creditFrozen: boolean,
): { regime: StrategyRegime; maxAllocationBps: number } {
  if (
    creditFrozen ||
    !candidate ||
    candidate.isTransfersPaused ||
    candidate.navStatus === "STALE_HEARTBEAT"
  ) {
    return { regime: "HALT_DEFENSIVE", maxAllocationBps: 0 };
  }
  if (candidate.navStatus === "OFF_HOURS_HOLD") {
    return { regime: "CAUTION_OFF_HOURS", maxAllocationBps: 4000 };
  }
  if (candidate.navAgeSeconds > 1800 || currentLtvBps >= 1500) {
    return { regime: "MEASURED_ACCUMULATE", maxAllocationBps: 7500 };
  }
  return { regime: "AGGRESSIVE_ACCUMULATE", maxAllocationBps: 10_000 };
}

export function createEnvLlmAdvisor(): LlmStrategyAdvisor | undefined {
  const apiKey = process.env.STRATEGIST_LLM_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) return undefined;

  const rawBase = (
    process.env.STRATEGIST_LLM_BASE_URL?.trim() ||
    process.env.STRATEGIST_LLM_URL?.trim() ||
    "https://api.openai.com/v1"
  ).replace(/\/$/, "");
  const endpoint = rawBase.endsWith("/chat/completions")
    ? rawBase
    : `${rawBase}/chat/completions`;
  const model = process.env.STRATEGIST_LLM_MODEL?.trim() || "gpt-4o-mini";
  const timeoutMs = Number(process.env.STRATEGIST_LLM_TIMEOUT_MS || "25000");

  return async (input) => {
    try {
      const compactPayload = {
        registeredTickers: input.registeredTickers,
        currentLtvBps: input.currentLtvBps,
        investableSurplusUsdc: input.investableSurplusUsdc,
        candidates: input.universe
          .filter((u) => input.registeredTickers.includes(u.ticker))
          .map((u) => ({
            ticker: u.ticker,
            score: u.compositeScore,
            navStatus: u.navStatus,
            ageSec: u.navAgeSeconds,
            priceUsd: u.impliedSharePriceUsd,
            corpAction: u.corporateActionDetected,
          })),
      };
      let res: Response | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${apiKey}`,
          },
          signal: AbortSignal.timeout(Number.isFinite(timeoutMs) ? timeoutMs : 15000),
          body: JSON.stringify({
            model,
            temperature: 0,
            max_tokens: 1024,
            messages: [
              {
                role: "system",
                content:
                  'Reply ONLY with a single raw JSON object (no markdown fences): {"selectedTicker": string, "allocationBps": number (0..10000), "thesis": string}. Choose selectedTicker strictly from registeredTickers.',
              },
              {
                role: "user",
                content: JSON.stringify(compactPayload),
              },
            ],
          }),
        });
        if (res.status !== 503 && res.status !== 429) break;
        await new Promise((r) => setTimeout(r, 800));
      }
      if (!res || !res.ok) return null;
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
      };
      const raw = json.choices?.[0]?.message?.content?.trim() || "";
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (!jsonMatch) return null;
      const parsed = JSON.parse(jsonMatch[0]) as Partial<LlmAdvisorProposal>;
      if (
        typeof parsed.selectedTicker !== "string" ||
        typeof parsed.allocationBps !== "number" ||
        !Number.isFinite(parsed.allocationBps)
      ) {
        return null;
      }
      return {
        selectedTicker: parsed.selectedTicker.trim(),
        allocationBps: Math.max(0, Math.min(10_000, Math.round(parsed.allocationBps))),
        thesis: typeof parsed.thesis === "string" ? parsed.thesis.slice(0, 180) : "LLM allocation",
      };
    } catch {
      return null;
    }
  };
}

export async function decideOverflowStrategy(args: {
  universe: readonly B20TelemetryRecord[];
  registeredAssets: readonly RegisteredVaultAsset[];
  investableSurplusRaw: bigint;
  currentLtvBps: number;
  creditFrozen: boolean;
  preferredTicker?: string;
  llmAdvisor?: LlmStrategyAdvisor;
  retainedBufferFloorRaw?: bigint;
}): Promise<StrategyDecision> {
  const scoredAll = scoreB20Universe(args.universe, args.currentLtvBps);
  const scoreBySymbol = new Map(scoredAll.map((c) => [c.ticker.toUpperCase(), c]));
  const preferredMainnetTicker = scoredAll[0]?.ticker ?? null;

  // Fail-closed: only registered assets with live market telemetry (never synthetic fallback scores) are eligible
  const healthyRegistered = args.registeredAssets
    .filter((pos) => !pos.paused && !pos.oracleStale && !pos.multiplierStale)
    .flatMap((pos) => {
      const scored = scoreBySymbol.get(pos.symbol.toUpperCase());
      return scored ? [{ pos, scored }] : [];
    })
    .filter((entry) => !entry.scored.isTransfersPaused && entry.scored.navStatus !== "STALE_HEARTBEAT")
    .sort(
      (a, b) =>
        b.scored.compositeScore - a.scored.compositeScore ||
        a.pos.symbol.localeCompare(b.pos.symbol),
    );

  if (args.creditFrozen || healthyRegistered.length === 0) {
    return {
      mode: "quant-v2",
      regime: "HALT_DEFENSIVE",
      selectedTicker: null,
      selectedB20Address: null,
      preferredMainnetTicker,
      allocationBps: 0,
      plannedSpendUsdc: "0",
      plannedSpendUsdcRaw: 0n,
      retainedBufferUsdc: formatUnits(args.investableSurplusRaw, 6),
      rationale: args.creditFrozen
        ? "Treasury creditFrozen active; holding 100% of surplus in USDC until LTV or oracle state recovers."
        : "Live market telemetry unavailable or no registered B20 asset has a fresh, unpaused oracle; holding 100% of surplus in USDC (fail-closed).",
      rankings: scoredAll.slice(0, 5),
      llmClamped: false,
    };
  }

  let chosen = healthyRegistered[0];
  if (args.preferredTicker) {
    const match = healthyRegistered.find(
      (e) => e.pos.symbol.toUpperCase() === args.preferredTicker!.toUpperCase(),
    );
    if (match && chosen.scored.compositeScore - match.scored.compositeScore <= 5) {
      chosen = match;
    }
  }

  const quantGate = classifyRegime(chosen.scored, args.currentLtvBps, args.creditFrozen);
  let finalAllocationBps = quantGate.maxAllocationBps;
  let mode: "quant-v2" | "llm-clamped-v2" = "quant-v2";
  let llmClamped = false;
  let rationale =
    chosen.scored.navStatus === "OFF_HOURS_HOLD"
      ? `Selected ${chosen.pos.symbol} (score ${chosen.scored.compositeScore}/100) under OFF_HOURS_HOLD; sizing down to ${finalAllocationBps / 100}% surplus to keep a ${(10_000 - finalAllocationBps) / 100}% overnight gap buffer.`
      : `Selected ${chosen.pos.symbol} (score ${chosen.scored.compositeScore}/100, ${chosen.scored.navStatus}) across ${scoredAll.length} Base B20 assets; deploying ${finalAllocationBps / 100}% of investable surplus.`;

  if (args.llmAdvisor) {
    const proposal = await args.llmAdvisor({
      universe: scoredAll,
      registeredTickers: healthyRegistered.map((e) => e.pos.symbol),
      currentLtvBps: args.currentLtvBps,
      investableSurplusUsdc: formatUnits(args.investableSurplusRaw, 6),
    });

    if (proposal) {
      mode = "llm-clamped-v2";
      const proposedEntry = healthyRegistered.find(
        (e) => e.pos.symbol.toUpperCase() === proposal.selectedTicker.toUpperCase(),
      );
      if (proposedEntry) {
        chosen = proposedEntry;
      } else {
        llmClamped = true;
      }

      const ceiling = classifyRegime(chosen.scored, args.currentLtvBps, args.creditFrozen);
      if (proposal.allocationBps > ceiling.maxAllocationBps) {
        finalAllocationBps = ceiling.maxAllocationBps;
        llmClamped = true;
      } else {
        finalAllocationBps = proposal.allocationBps;
      }

      rationale = llmClamped
        ? `LLM proposal clamped to safe quant bounds (${chosen.pos.symbol} @ ${finalAllocationBps / 100}% max under ${ceiling.regime}): ${proposal.thesis}`
        : `LLM advisor selected ${chosen.pos.symbol} @ ${finalAllocationBps / 100}% (${ceiling.regime}): ${proposal.thesis}`;
    }
  }

  const effectiveGate = classifyRegime(chosen.scored, args.currentLtvBps, args.creditFrozen);
  const rawFloor = args.retainedBufferFloorRaw ?? 0n;
  const clampedFloorRaw = rawFloor > 0n ? rawFloor : 0n;
  const protectedFloorRaw =
    effectiveGate.regime === "CAUTION_OFF_HOURS" ? clampedFloorRaw : 0n;
  const deployableSurplusRaw =
    args.investableSurplusRaw > protectedFloorRaw
      ? args.investableSurplusRaw - protectedFloorRaw
      : 0n;
  const plannedSpendUsdcRaw = (deployableSurplusRaw * BigInt(finalAllocationBps)) / 10_000n;
  const retainedRaw = args.investableSurplusRaw - plannedSpendUsdcRaw;

  return {
    mode,
    regime: effectiveGate.regime,
    selectedTicker: chosen.pos.symbol,
    selectedB20Address: chosen.pos.asset,
    preferredMainnetTicker,
    allocationBps: finalAllocationBps,
    plannedSpendUsdc: formatUnits(plannedSpendUsdcRaw, 6),
    plannedSpendUsdcRaw,
    retainedBufferUsdc: formatUnits(retainedRaw, 6),
    rationale,
    rankings: scoredAll.slice(0, 5),
    llmClamped,
  };
}
