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

export const TREASURY_ABI = parseAbi([
  "function depositRevenue(uint256 amount, bytes32 memo) external",
  "function syncUnallocatedRevenue(bytes32 memo) external",
  "function investOverflow(uint256 usdcAmount, uint256 minRawAmount, bytes32 memo) external",
  "function drawWorkingCapital(uint256 usdcAmount, bytes32 memo) external",
  "function repayDebt(uint256 usdcAmount, bytes32 memo) external",
  "function deleverageB20(uint256 rawAmount, bytes32 memo) external",
  "function spendOperatingCost(address to, uint256 usdcAmount, bytes32 memo) external",
  "function setReferencePrice(uint256 newPriceUsdc) external",
  "function referencePriceUsdc() view returns (uint256)",
  "function getHealth() view returns ((uint256 operatingReserve, uint256 operatingReserveFloor, uint256 investableSurplus, uint256 b20RawBalance, uint256 b20UiShares, uint256 collateralValueUsdc, uint256 debtUsdc, uint256 currentLtvBps, uint256 maxLtvBps, bool priceStale, bool creditFrozen))",
  "error ReserveFloorProtected(uint256 requested, uint256 availableSurplus)",
  "error CreditFrozen()",
  "error B20TokenPaused()",
  "error B20PolicyBlocked(address account)",
  "error StalePriceAfterMultiplierChange(uint256 anchorMultiplier, uint256 currentMultiplier)",
  "error CollateralLtvExceeded(uint256 projectedLtvBps, uint256 maxLtvBps)",
]);

const B20_HELPER_ABI = parseAbi([
  "function isPaused(uint8 feature) view returns (bool)",
  "function fromUIAmount(uint256 uiAmount) view returns (uint256)",
  "function toUIAmount(uint256 rawAmount) view returns (uint256)",
]);

const ERC20_BAL_ABI = parseAbi(["function balanceOf(address account) view returns (uint256)"]);

const BPS = 10_000n;
const SHARE_UNIT = 100_000_000n;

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
    priceStale: h.priceStale,
    creditFrozen: h.creditFrozen,
  };
}

export interface AgentActionRecord {
  action:
    | "sync_revenue"
    | "repay_debt_from_surplus"
    | "deleverage_collateral"
    | "invest_overflow_b20"
    | "draw_working_capital"
    | "spend_operating_cost";
  txHash: Hex;
  amount: string;
  memo: Hex;
}

export interface AgentCycleReport {
  builderCode: string;
  beforeHealth: TreasuryHealthView;
  afterHealth: TreasuryHealthView;
  actions: AgentActionRecord[];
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

  constructor(cfg: SpillwayAgentConfig) {
    this.publicClient = cfg.publicClient;
    this.agentWallet = cfg.agentWallet;
    this.treasuryAddress = cfg.treasuryAddress;
    this.usdcAddress = cfg.usdcAddress;
    this.b20Address = cfg.b20Address;
    this.builderCode = cfg.builderCode;
    this.dataSuffix = cfg.dataSuffix;
    this.minOverflowInvestUsdc = cfg.minOverflowInvestUsdc ?? 1_000_000n; // 1.00 USDC
  }

  async readHealth(): Promise<TreasuryHealthView> {
    const [raw, refPrice] = await Promise.all([
      this.publicClient.readContract({
        address: this.treasuryAddress,
        abi: TREASURY_ABI,
        functionName: "getHealth",
      }),
      this.publicClient.readContract({
        address: this.treasuryAddress,
        abi: TREASURY_ABI,
        functionName: "referencePriceUsdc",
      }),
    ]);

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
      referencePriceUsdc: formatUnits(refPrice, 6),
      priceStale: raw.priceStale,
      creditFrozen: raw.creditFrozen,
      operatingReserveRaw: raw.operatingReserve,
      operatingReserveFloorRaw: raw.operatingReserveFloor,
      investableSurplusRaw: raw.investableSurplus,
      b20RawBalanceRaw: raw.b20RawBalance,
      b20UiSharesRaw: raw.b20UiShares,
      collateralValueUsdcRaw: raw.collateralValueUsdc,
      debtUsdcRaw: raw.debtUsdc,
      referencePriceUsdcRaw: refPrice,
    };
  }

  async settleAndRebalance(memoLabel: string): Promise<AgentCycleReport> {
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
      const txHash = await this.sendAttributed("syncUnallocatedRevenue", [memo]);
      actions.push({
        action: "sync_revenue",
        txHash,
        amount: `${formatUnits(unallocated, 6)} USDC`,
        memo,
      });
    }

    let current = await this.readHealth();
    const b20Paused = await this.publicClient.readContract({
      address: this.b20Address,
      abi: B20_HELPER_ABI,
      functionName: "isPaused",
      args: [0],
    });

    // Track 2.3: Defensive debt repayment & collateral deleverage when LTV >= maxLtvBps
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
        !b20Paused &&
        current.debtUsdcRaw > 0n &&
        BigInt(current.currentLtvBps) >= BigInt(current.maxLtvBps) &&
        !current.priceStale &&
        current.b20RawBalanceRaw > 0n
      ) {
        const rawToUnwind = this.computeDeleverageRaw(current);
        if (rawToUnwind > 0n) {
          const uiUnwind = await this.publicClient.readContract({
            address: this.b20Address,
            abi: B20_HELPER_ABI,
            functionName: "toUIAmount",
            args: [rawToUnwind],
          });
          const projectedProceeds = (uiUnwind * current.referencePriceUsdcRaw) / SHARE_UNIT;
          if (projectedProceeds > 0n) {
            const txHash = await this.sendAttributed("deleverageB20", [rawToUnwind, memo]);
            actions.push({
              action: "deleverage_collateral",
              txHash,
              amount: `${formatUnits(rawToUnwind, 8)} B20`,
              memo,
            });
            current = await this.readHealth();
          }
        }
      }
    }

    // Track 2.1: Only invest overflow above Operating Reserve floor when healthy
    if (
      !b20Paused &&
      !current.creditFrozen &&
      current.operatingReserveRaw >= current.operatingReserveFloorRaw &&
      current.investableSurplusRaw >= this.minOverflowInvestUsdc
    ) {
      const expectedUi =
        (current.investableSurplusRaw * SHARE_UNIT) / current.referencePriceUsdcRaw;
      const expectedRaw =
        expectedUi > 0n
          ? await this.publicClient.readContract({
              address: this.b20Address,
              abi: B20_HELPER_ABI,
              functionName: "fromUIAmount",
              args: [expectedUi],
            })
          : 0n;

      if (expectedRaw > 0n) {
        const minRawAmount = (expectedRaw * 99n) / 100n || 1n;
        const spent = current.investableSurplusRaw;
        const txHash = await this.sendAttributed("investOverflow", [spent, minRawAmount, memo]);
        actions.push({
          action: "invest_overflow_b20",
          txHash,
          amount: `${formatUnits(spent, 6)} USDC`,
          memo,
        });
      }
    }

    const afterHealth = await this.readHealth();
    return { builderCode: this.builderCode, beforeHealth, afterHealth, actions };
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
    // Strictly below maxLtvBps under contract's ceilDiv(debt * BPS, colVal) < maxLtvBps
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
        /ReserveFloorProtected|CreditFrozen|B20TokenPaused|B20PolicyBlocked|StalePriceAfterMultiplierChange/,
      );
      return {
        reverted: true,
        errorName: match ? match[0] : "ContractReverted",
        rawMessage: msg.slice(0, 320),
      };
    }
  }

  private computeDeleverageRaw(health: TreasuryHealthView): bigint {
    if (health.collateralValueUsdcRaw === 0n) return 0n;
    const targetLtv = (BigInt(health.maxLtvBps) * 2n) / 3n;
    const numerator = health.debtUsdcRaw * BPS - targetLtv * health.collateralValueUsdcRaw;
    if (numerator <= 0n) return 0n;
    const denom = BPS - targetLtv;
    const targetProceeds = (numerator + denom - 1n) / denom;
    if (targetProceeds >= health.collateralValueUsdcRaw) {
      return health.b20RawBalanceRaw;
    }
    const rawNeeded =
      (targetProceeds * health.b20RawBalanceRaw + health.collateralValueUsdcRaw - 1n) /
      health.collateralValueUsdcRaw;
    return rawNeeded > health.b20RawBalanceRaw ? health.b20RawBalanceRaw : rawNeeded;
  }

  private async sendAttributed(
    functionName:
      | "syncUnallocatedRevenue"
      | "investOverflow"
      | "drawWorkingCapital"
      | "repayDebt"
      | "deleverageB20"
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
