import {
  concatHex,
  encodeFunctionData,
  formatUnits,
  keccak256,
  parseAbi,
  stringToHex,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { fetchAllB20Telemetry, type B20TelemetryRecord } from "../b20/telemetry.js";
import {
  createEnvLlmAdvisor,
  decideOverflowStrategy,
  serializeStrategyDecision,
  type LlmStrategyAdvisor,
  type RegisteredVaultAsset,
  type StrategyDecision,
  type StrategyDecisionSerialized,
} from "./strategist.js";

export const TREASURY_ABI = parseAbi([
  "function depositRevenue(uint256 amount, bytes32 memo) external",
  "function syncUnallocatedRevenue(bytes32 memo) external",
  "function syncMultiplierAnchor(address b20Addr) external",
  "function investOverflow(uint256 usdcAmount, uint256 minRawAmount, bytes32 memo) external",
  "function investOverflowAsset(address b20Addr, uint256 usdcAmount, uint256 minRawAmount, bytes32 memo) external",
  "function drawWorkingCapital(uint256 usdcAmount, bytes32 memo) external",
  "function repayDebt(uint256 usdcAmount, bytes32 memo) external",
  "function deleverageB20(uint256 rawAmount, bytes32 memo) external",
  "function deleverageAsset(address b20Addr, uint256 rawAmount, uint256 minUsdcOut, bytes32 memo) external",
  "function spendOperatingCost(address to, uint256 usdcAmount, bytes32 memo) external",
  "function referencePriceUsdc() view returns (uint256)",
  "function maxSlippageBps() view returns (uint256)",
  "function getHealth() view returns ((uint256 operatingReserve, uint256 operatingReserveFloor, uint256 investableSurplus, uint256 b20RawBalance, uint256 b20UiShares, uint256 collateralValueUsdc, uint256 debtUsdc, uint256 currentLtvBps, uint256 maxLtvBps, uint256 referencePriceUsdc, uint256 oracleUpdatedAt, bool oracleStale, bool priceStale, bool creditFrozen))",
  "function getPortfolio() view returns ((address asset, address oracle, string symbol, uint256 rawBalance, uint256 uiShares, uint256 collateralValueUsdc, uint256 impliedSharePriceUsdc, uint256 oracleUpdatedAt, bool oracleStale, bool multiplierStale, bool paused)[])",
  "error ReserveFloorProtected(uint256 requested, uint256 availableSurplus)",
  "error CreditFrozen()",
  "error B20TokenPaused()",
  "error B20PolicyBlocked(address account)",
  "error InvalidOracleRound(address b20Asset)",
  "error StaleOraclePrice(address b20Asset, uint256 updatedAt, uint256 maxOracleDelay)",
  "error StalePriceAfterMultiplierChange(uint256 anchorMultiplier, uint256 currentMultiplier)",
  "error OracleRoundNotUpdated(uint80 anchorRoundId, uint80 currentRoundId)",
  "error ExcessiveVenueSlippage(uint256 actualOut, uint256 minimumExpected)",
  "error CollateralLtvExceeded(uint256 projectedLtvBps, uint256 maxLtvBps)",
]);

const ERC20_BAL_ABI = parseAbi(["function balanceOf(address account) view returns (uint256)"]);

const BPS = 10_000n;

export interface TreasuryHealthSerialized {
  operatingReserve: string;
  operatingReserveFloor: string;
  investableSurplus: string;
  b20RawBalance: string;
  b20UiShares: string;
  collateralValueUsdc: string;
  debtUsdc: string;
  currentLtvBps: number;
  maxLtvBps: number;
  referencePriceUsdc: string;
  oracleUpdatedAt: number;
  oracleStale: boolean;
  priceStale: boolean;
  creditFrozen: boolean;
}

export interface TreasuryHealthView extends TreasuryHealthSerialized {
  operatingReserveRaw: bigint;
  operatingReserveFloorRaw: bigint;
  investableSurplusRaw: bigint;
  b20RawBalanceRaw: bigint;
  b20UiSharesRaw: bigint;
  collateralValueUsdcRaw: bigint;
  debtUsdcRaw: bigint;
  referencePriceUsdcRaw: bigint;
}

export interface PortfolioAssetSerialized {
  asset: Address;
  oracle: Address;
  symbol: string;
  rawBalance: string;
  uiShares: string;
  collateralValueUsdc: string;
  impliedSharePriceUsdc: string;
  oracleUpdatedAt: number;
  oracleStale: boolean;
  multiplierStale: boolean;
  paused: boolean;
}

export interface PortfolioAssetView extends PortfolioAssetSerialized, RegisteredVaultAsset {}

export function serializeHealth(h: TreasuryHealthView): TreasuryHealthSerialized {
  return {
    operatingReserve: h.operatingReserve,
    operatingReserveFloor: h.operatingReserveFloor,
    investableSurplus: h.investableSurplus,
    b20RawBalance: h.b20RawBalance,
    b20UiShares: h.b20UiShares,
    collateralValueUsdc: h.collateralValueUsdc,
    debtUsdc: h.debtUsdc,
    currentLtvBps: h.currentLtvBps,
    maxLtvBps: h.maxLtvBps,
    referencePriceUsdc: h.referencePriceUsdc,
    oracleUpdatedAt: h.oracleUpdatedAt,
    oracleStale: h.oracleStale,
    priceStale: h.priceStale,
    creditFrozen: h.creditFrozen,
  };
}

export function serializePortfolio(items: readonly PortfolioAssetView[]): PortfolioAssetSerialized[] {
  return items.map((p) => ({
    asset: p.asset,
    oracle: p.oracle,
    symbol: p.symbol,
    rawBalance: p.rawBalance,
    uiShares: p.uiShares,
    collateralValueUsdc: p.collateralValueUsdc,
    impliedSharePriceUsdc: p.impliedSharePriceUsdc,
    oracleUpdatedAt: p.oracleUpdatedAt,
    oracleStale: p.oracleStale,
    multiplierStale: p.multiplierStale,
    paused: p.paused,
  }));
}

export interface AgentActionRecord {
  action:
    | "sync_revenue"
    | "sync_multiplier_anchor"
    | "repay_debt_from_surplus"
    | "deleverage_collateral"
    | "invest_overflow_b20"
    | "draw_working_capital"
    | "spend_operating_cost";
  txHash: Hex;
  amount: string;
  memo: Hex;
  ticker?: string;
}

export interface AgentCycleReport {
  builderCode: string;
  beforeHealth: TreasuryHealthView;
  afterHealth: TreasuryHealthView;
  actions: AgentActionRecord[];
  strategyDecision: StrategyDecision | null;
}

export interface AgentCycleSerialized {
  builderCode: string;
  actions: AgentActionRecord[];
  beforeHealth: TreasuryHealthSerialized;
  afterHealth: TreasuryHealthSerialized;
  strategyDecision: StrategyDecisionSerialized | null;
}

export function serializeAgentCycle(cycle: AgentCycleReport): AgentCycleSerialized {
  return {
    builderCode: cycle.builderCode,
    actions: cycle.actions,
    beforeHealth: serializeHealth(cycle.beforeHealth),
    afterHealth: serializeHealth(cycle.afterHealth),
    strategyDecision: cycle.strategyDecision
      ? serializeStrategyDecision(cycle.strategyDecision)
      : null,
  };
}

export interface NegativeProofResult {
  reverted: boolean;
  errorName: string;
  rawMessage: string;
}

export interface SpillwayAgentConfig {
  publicClient: PublicClient;
  agentWallet: WalletClient;
  treasuryAddress: Address;
  usdcAddress: Address;
  b20Address: Address;
  builderCode: string;
  dataSuffix: Hex;
  minOverflowInvestUsdc?: bigint;
  fetchUniverseTelemetry?: () => Promise<B20TelemetryRecord[]>;
  llmAdvisor?: LlmStrategyAdvisor;
}

export class SpillwayAgentController {
  readonly publicClient: PublicClient;
  readonly agentWallet: WalletClient;
  readonly treasuryAddress: Address;
  readonly usdcAddress: Address;
  readonly b20Address: Address;
  readonly builderCode: string;
  readonly dataSuffix: Hex;
  readonly minOverflowInvestUsdc: bigint;
  readonly fetchUniverseTelemetry: () => Promise<B20TelemetryRecord[]>;
  readonly llmAdvisor?: LlmStrategyAdvisor;
  private offHoursRetainedBufferRaw = 0n;

  constructor(cfg: SpillwayAgentConfig) {
    this.publicClient = cfg.publicClient;
    this.agentWallet = cfg.agentWallet;
    this.treasuryAddress = cfg.treasuryAddress;
    this.usdcAddress = cfg.usdcAddress;
    this.b20Address = cfg.b20Address;
    this.builderCode = cfg.builderCode;
    this.dataSuffix = cfg.dataSuffix;
    this.minOverflowInvestUsdc = cfg.minOverflowInvestUsdc ?? 50_000n; // 0.05 USDC
    this.fetchUniverseTelemetry = cfg.fetchUniverseTelemetry ?? fetchAllB20Telemetry;
    this.llmAdvisor = cfg.llmAdvisor ?? createEnvLlmAdvisor();
  }

  async readHealth(): Promise<TreasuryHealthView> {
    const raw = await this.publicClient.readContract({
      address: this.treasuryAddress,
      abi: TREASURY_ABI,
      functionName: "getHealth",
    });

    return {
      operatingReserve: formatUnits(raw.operatingReserve, 6),
      operatingReserveFloor: formatUnits(raw.operatingReserveFloor, 6),
      investableSurplus: formatUnits(raw.investableSurplus, 6),
      b20RawBalance: formatUnits(raw.b20RawBalance, 8),
      b20UiShares: formatUnits(raw.b20UiShares, 8),
      collateralValueUsdc: formatUnits(raw.collateralValueUsdc, 6),
      debtUsdc: formatUnits(raw.debtUsdc, 6),
      currentLtvBps: Number(raw.currentLtvBps),
      maxLtvBps: Number(raw.maxLtvBps),
      referencePriceUsdc: formatUnits(raw.referencePriceUsdc, 6),
      oracleUpdatedAt: Number(raw.oracleUpdatedAt),
      oracleStale: raw.oracleStale,
      priceStale: raw.priceStale,
      creditFrozen: raw.creditFrozen,
      operatingReserveRaw: raw.operatingReserve,
      operatingReserveFloorRaw: raw.operatingReserveFloor,
      investableSurplusRaw: raw.investableSurplus,
      b20RawBalanceRaw: raw.b20RawBalance,
      b20UiSharesRaw: raw.b20UiShares,
      collateralValueUsdcRaw: raw.collateralValueUsdc,
      debtUsdcRaw: raw.debtUsdc,
      referencePriceUsdcRaw: raw.referencePriceUsdc,
    };
  }

  async readPortfolio(): Promise<PortfolioAssetView[]> {
    const raw = await this.publicClient.readContract({
      address: this.treasuryAddress,
      abi: TREASURY_ABI,
      functionName: "getPortfolio",
    });

    return raw.map((item) => ({
      asset: item.asset,
      oracle: item.oracle,
      symbol: item.symbol,
      rawBalance: formatUnits(item.rawBalance, 8),
      uiShares: formatUnits(item.uiShares, 8),
      collateralValueUsdc: formatUnits(item.collateralValueUsdc, 6),
      impliedSharePriceUsdc: formatUnits(item.impliedSharePriceUsdc, 6),
      oracleUpdatedAt: Number(item.oracleUpdatedAt),
      oracleStale: item.oracleStale,
      multiplierStale: item.multiplierStale,
      paused: item.paused,
      rawBalanceRaw: item.rawBalance,
      uiSharesRaw: item.uiShares,
      collateralValueUsdcRaw: item.collateralValueUsdc,
      impliedSharePriceUsdcRaw: item.impliedSharePriceUsdc,
    }));
  }

  async settleAndRebalance(
    memoLabel: string,
    preferredTicker?: string,
    preloadedUniverse?: readonly B20TelemetryRecord[],
  ): Promise<AgentCycleReport> {
    const beforeHealth = await this.readHealth();
    const actions: AgentActionRecord[] = [];
    const memo = keccak256(stringToHex(memoLabel));

    const usdcBal = await this.publicClient.readContract({
      address: this.usdcAddress,
      abi: ERC20_BAL_ABI,
      functionName: "balanceOf",
      args: [this.treasuryAddress],
    });
    const accounted = beforeHealth.operatingReserveRaw + beforeHealth.investableSurplusRaw;

    if (usdcBal > accounted) {
      const unallocated = usdcBal - accounted;
      try {
        const txHash = await this.sendAttributed("syncUnallocatedRevenue", [memo]);
        actions.push({
          action: "sync_revenue",
          txHash,
          amount: `${formatUnits(unallocated, 6)} USDC`,
          memo,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // Concurrent settlement may have already synced unallocated USDC; continue to rebalance cleanly
        if (!msg.includes("ZeroAmount") && !msg.includes("0x2c5211c6")) {
          throw err;
        }
      }
    }

    let current = await this.readHealth();
    let portfolio = await this.readPortfolio();

    // Defensive debt repayment & multi-asset collateral deleverage when LTV >= maxLtvBps
    if (current.debtUsdcRaw > 0n && BigInt(current.currentLtvBps) >= BigInt(current.maxLtvBps)) {
      if (current.investableSurplusRaw > 0n) {
        const repayTarget =
          current.investableSurplusRaw > current.debtUsdcRaw
            ? current.debtUsdcRaw
            : current.investableSurplusRaw;
        const txHash = await this.sendAttributed("repayDebt", [repayTarget, memo]);
        actions.push({
          action: "repay_debt_from_surplus",
          txHash,
          amount: `${formatUnits(repayTarget, 6)} USDC`,
          memo,
        });
        current = await this.readHealth();
      }

      if (
        current.debtUsdcRaw > 0n &&
        BigInt(current.currentLtvBps) >= BigInt(current.maxLtvBps)
      ) {
        const unwindable = portfolio
          .filter(
            (p) => !p.paused && !p.oracleStale && !p.multiplierStale && p.rawBalanceRaw > 0n && p.collateralValueUsdcRaw > 0n,
          )
          .sort((a, b) => (b.collateralValueUsdcRaw > a.collateralValueUsdcRaw ? 1 : -1));

        for (const pos of unwindable) {
          if (
            current.debtUsdcRaw === 0n ||
            BigInt(current.currentLtvBps) < BigInt(current.maxLtvBps)
          ) {
            break;
          }
          const targetProceeds = this.computeTargetDeleverageProceeds(current);
          if (targetProceeds === 0n) break;

          const rawToUnwind =
            targetProceeds >= pos.collateralValueUsdcRaw
              ? pos.rawBalanceRaw
              : (targetProceeds * pos.rawBalanceRaw + pos.collateralValueUsdcRaw - 1n) /
                pos.collateralValueUsdcRaw;
          const clampedRaw = rawToUnwind > pos.rawBalanceRaw ? pos.rawBalanceRaw : rawToUnwind;

          if (clampedRaw > 0n) {
            const txHash = await this.sendAttributed("deleverageAsset", [
              pos.asset,
              clampedRaw,
              0n,
              memo,
            ]);
            actions.push({
              action: "deleverage_collateral",
              txHash,
              amount: `${formatUnits(clampedRaw, 8)} ${pos.symbol}`,
              memo,
              ticker: pos.symbol,
            });
            current = await this.readHealth();
          }
        }
      }
    }

    // Multi-asset strategy decision & intel-gated overflow sizing
    let universe: readonly B20TelemetryRecord[] = preloadedUniverse ?? [];
    if (universe.length === 0) {
      try {
        universe = await this.fetchUniverseTelemetry();
      } catch {
        universe = [];
      }
    }

    portfolio = await this.readPortfolio();
    const strategyDecision = await decideOverflowStrategy({
      universe,
      registeredAssets: portfolio,
      investableSurplusRaw: current.investableSurplusRaw,
      currentLtvBps: current.currentLtvBps,
      creditFrozen: current.creditFrozen,
      preferredTicker,
      llmAdvisor: this.llmAdvisor,
      retainedBufferFloorRaw: this.offHoursRetainedBufferRaw,
    });

    if (
      !current.creditFrozen &&
      current.operatingReserveRaw >= current.operatingReserveFloorRaw &&
      strategyDecision.selectedB20Address &&
      strategyDecision.plannedSpendUsdcRaw >= this.minOverflowInvestUsdc
    ) {
      const txHash = await this.sendAttributed("investOverflowAsset", [
        strategyDecision.selectedB20Address,
        strategyDecision.plannedSpendUsdcRaw,
        1n,
        memo,
      ]);
      actions.push({
        action: "invest_overflow_b20",
        txHash,
        amount: `${formatUnits(strategyDecision.plannedSpendUsdcRaw, 6)} USDC -> ${strategyDecision.selectedTicker}`,
        memo,
        ticker: strategyDecision.selectedTicker ?? undefined,
      });
    }

    const afterHealth = await this.readHealth();
    if (strategyDecision.regime === "CAUTION_OFF_HOURS") {
      this.offHoursRetainedBufferRaw = afterHealth.investableSurplusRaw;
    } else if (
      strategyDecision.regime === "AGGRESSIVE_ACCUMULATE" ||
      strategyDecision.regime === "MEASURED_ACCUMULATE"
    ) {
      this.offHoursRetainedBufferRaw = 0n;
    }
    return {
      builderCode: this.builderCode,
      beforeHealth,
      afterHealth,
      actions,
      strategyDecision,
    };
  }

  async ensureWorkingCapital(
    requiredReserveUsdc: bigint,
    memoLabel: string,
  ): Promise<AgentActionRecord | null> {
    const health = await this.readHealth();
    if (health.operatingReserveRaw >= requiredReserveUsdc || health.creditFrozen) {
      return null;
    }
    if (health.collateralValueUsdcRaw === 0n) {
      return null;
    }
    const safeMaxDebt =
      (health.collateralValueUsdcRaw * (BigInt(health.maxLtvBps) - 1n)) / BPS;
    if (safeMaxDebt <= health.debtUsdcRaw) {
      return null;
    }
    const headroom = safeMaxDebt - health.debtUsdcRaw;
    const deficit = requiredReserveUsdc - health.operatingReserveRaw;
    const borrowAmount = deficit < headroom ? deficit : headroom;
    if (borrowAmount === 0n) {
      return null;
    }

    const memo = keccak256(stringToHex(memoLabel));
    const txHash = await this.sendAttributed("drawWorkingCapital", [borrowAmount, memo]);
    return {
      action: "draw_working_capital",
      txHash,
      amount: `${formatUnits(borrowAmount, 6)} USDC`,
      memo,
    };
  }

  async spendOperatingCost(
    to: Address,
    usdcAmount: bigint,
    memoLabel: string,
  ): Promise<AgentActionRecord> {
    const memo = keccak256(stringToHex(memoLabel));
    const txHash = await this.sendAttributed("spendOperatingCost", [to, usdcAmount, memo]);
    return {
      action: "spend_operating_cost",
      txHash,
      amount: `${formatUnits(usdcAmount, 6)} USDC`,
      memo,
    };
  }

  async simulateIllegalReserveSpend(usdcAmount: bigint): Promise<NegativeProofResult> {
    const memo = keccak256(stringToHex("negative-proof-reserve-violation"));
    const account = this.agentWallet.account;
    if (!account) throw new Error("Agent wallet account is required");

    try {
      await this.publicClient.simulateContract({
        account,
        address: this.treasuryAddress,
        abi: TREASURY_ABI,
        functionName: "investOverflow",
        args: [usdcAmount, 1n, memo],
      });
      return {
        reverted: false,
        errorName: "NONE",
        rawMessage: "Unexpectedly succeeded without reverting",
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const match = msg.match(
        /ReserveFloorProtected|CreditFrozen|B20TokenPaused|B20PolicyBlocked|StaleOraclePrice|InvalidOracleRound|StalePriceAfterMultiplierChange|ExcessiveVenueSlippage/,
      );
      return {
        reverted: true,
        errorName: match ? match[0] : "ContractReverted",
        rawMessage: msg.slice(0, 320),
      };
    }
  }

  private computeTargetDeleverageProceeds(health: TreasuryHealthView): bigint {
    if (health.collateralValueUsdcRaw === 0n) return 0n;
    const targetLtv = (BigInt(health.maxLtvBps) * 2n) / 3n;
    const numerator = health.debtUsdcRaw * BPS - targetLtv * health.collateralValueUsdcRaw;
    if (numerator <= 0n) return 0n;
    const denom = BPS - targetLtv;
    return (numerator + denom - 1n) / denom;
  }

  private async sendAttributed(
    functionName:
      | "syncUnallocatedRevenue"
      | "syncMultiplierAnchor"
      | "investOverflow"
      | "investOverflowAsset"
      | "drawWorkingCapital"
      | "repayDebt"
      | "deleverageB20"
      | "deleverageAsset"
      | "spendOperatingCost",
    args: readonly unknown[],
  ): Promise<Hex> {
    const account = this.agentWallet.account;
    if (!account) throw new Error("Agent wallet account is required");

    const encoded = encodeFunctionData({
      abi: TREASURY_ABI,
      functionName,
      args: args as never,
    });
    const data = concatHex([encoded, this.dataSuffix]);
    const txHash = await this.agentWallet.sendTransaction({
      account,
      chain: this.agentWallet.chain,
      to: this.treasuryAddress,
      data,
    });
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== "success") {
      throw new Error(`Transaction reverted onchain: ${functionName} (${txHash})`);
    }
    return txHash;
  }
}
