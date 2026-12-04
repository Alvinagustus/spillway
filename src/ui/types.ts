export interface B20AssetTelemetry {
  ticker: string;
  company: string;
  tokenNavUsd: string;
  impliedSharePriceUsd: string;
  multiplierFormatted: string;
  corporateActionDetected: boolean;
  uiShares: string;
  isTransfersPaused: boolean;
  navStatus: "LIVE" | "OFF_HOURS_HOLD" | "STALE_HEARTBEAT";
  fetchedAt: string;
}

export interface PortfolioAsset {
  asset: string;
  oracle: string;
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

export interface TreasuryHealth {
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

export interface TreasuryApiResponse {
  chainId: number;
  treasuryAddress: string;
  usdcAddress: string;
  b20Address: string;
  navOracleAddress?: string | null;
  venueAddress?: string | null;
  builderCode: string;
  health: TreasuryHealth;
  portfolio?: PortfolioAsset[];
  recentEvents: {
    revenueRoutedCount: number;
    overflowInvestedCount: number;
    latestTxHashes: string[];
  };
  complianceNotice: string;
}

export interface TraceEntry {
  id: string;
  timestamp: string;
  phase: "OBSERVE" | "DECIDE" | "EXECUTE" | "VERIFY" | "REVERT_PROOF";
  summary: string;
  txHash?: string;
  memo?: string;
}
