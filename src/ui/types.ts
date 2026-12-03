export interface B20AssetTelemetry {
  ticker: string;
  company: string;
  address: string;
  navFeed: string;
  onchainSymbol: string;
  decimals: number;
  rawSupply: string;
  rawShares: string;
  uiSupply: string;
  uiShares: string;
  multiplierWad: string;
  multiplierFormatted: string;
  corporateActionDetected: boolean;
  driftBps: string;
  pausedFeatures: number[];
  isTransfersPaused: boolean;
  tokenNavUsd: string;
  impliedSharePriceUsd: string;
  impliedSharePriceUsdc6: string;
  marketCapUsd: string;
  navUpdatedAt: string;
  navAgeSeconds: number;
  navStatus: "LIVE" | "OFF_HOURS_HOLD" | "STALE_HEARTBEAT";
  fetchedAt: string;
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
  priceStale: boolean;
  creditFrozen: boolean;
}

export interface TreasuryApiResponse {
  chainId: number;
  treasuryAddress: string;
  usdcAddress: string;
  b20Address: string;
  builderCode: string;
  health: TreasuryHealth;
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
