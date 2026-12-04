import { createPublicClient, formatUnits, http, parseAbi, type PublicClient } from "viem";
import { base } from "viem/chains";
import {
  BASE_MAINNET_RPC,
  B20_MAINNET_ASSETS,
  findB20Asset,
  type B20AssetMeta,
} from "./registry.js";

const B20_READ_ABI = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function totalSupplyUI() view returns (uint256)",
  "function uiMultiplier() view returns (uint256)",
  "function pausedFeatures() view returns (uint8[])",
  "function isPaused(uint8 feature) view returns (bool)",
]);

const CHAINLINK_FEED_ABI = parseAbi([
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

const WAD = 10n ** 18n;
const CALLS_PER_ASSET = 9;

export type NavStatus = "LIVE" | "OFF_HOURS_HOLD" | "STALE_HEARTBEAT";

export interface PublicB20TelemetrySummary {
  ticker: string;
  company: string;
  tokenNavUsd: string;
  impliedSharePriceUsd: string;
  multiplierFormatted: string;
  corporateActionDetected: boolean;
  uiShares: string;
  isTransfersPaused: boolean;
  navStatus: NavStatus;
  fetchedAt: string;
}

export function toPublicTelemetrySummary(r: B20TelemetryRecord): PublicB20TelemetrySummary {
  return {
    ticker: r.ticker,
    company: r.company,
    tokenNavUsd: r.tokenNavUsd,
    impliedSharePriceUsd: r.impliedSharePriceUsd,
    multiplierFormatted: r.multiplierFormatted,
    corporateActionDetected: r.corporateActionDetected,
    uiShares: r.uiShares,
    isTransfersPaused: r.isTransfersPaused,
    navStatus: r.navStatus,
    fetchedAt: r.fetchedAt,
  };
}

export interface B20TelemetryRecord {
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
  navStatus: NavStatus;
  fetchedAt: string;
}

const clientCache = new Map<string, PublicClient>();

export function createBaseMainnetClient(rpcUrl = BASE_MAINNET_RPC): PublicClient {
  const existing = clientCache.get(rpcUrl);
  if (existing) return existing;
  const client = createPublicClient({
    chain: base,
    transport: http(rpcUrl, { timeout: 15_000 }),
  }) as PublicClient;
  clientCache.set(rpcUrl, client);
  return client;
}

function formatFixedDecimal(raw: bigint, decimals: number, fractionDigits: number): string {
  const full = formatUnits(raw, decimals);
  const [intPart, fracPart = ""] = full.split(".");
  if (fractionDigits === 0) return intPart;
  return `${intPart}.${fracPart.padEnd(fractionDigits, "0").slice(0, fractionDigits)}`;
}

function formatDriftBps(multiplierWad: bigint): string {
  const diff = multiplierWad >= WAD ? multiplierWad - WAD : WAD - multiplierWad;
  const hundredthsBps = diff / 10n ** 12n;
  return formatFixedDecimal(hundredthsBps, 2, 2);
}

function classifyNavStatus(ageSeconds: number): NavStatus {
  if (ageSeconds <= 3600) return "LIVE";
  if (ageSeconds <= 86400) return "OFF_HOURS_HOLD";
  return "STALE_HEARTBEAT";
}

function buildAssetContracts(asset: B20AssetMeta) {
  return [
    { address: asset.address, abi: B20_READ_ABI, functionName: "symbol" as const },
    { address: asset.address, abi: B20_READ_ABI, functionName: "decimals" as const },
    { address: asset.address, abi: B20_READ_ABI, functionName: "totalSupply" as const },
    { address: asset.address, abi: B20_READ_ABI, functionName: "totalSupplyUI" as const },
    { address: asset.address, abi: B20_READ_ABI, functionName: "uiMultiplier" as const },
    { address: asset.address, abi: B20_READ_ABI, functionName: "pausedFeatures" as const },
    { address: asset.address, abi: B20_READ_ABI, functionName: "isPaused" as const, args: [0] as const },
    { address: asset.navFeed, abi: CHAINLINK_FEED_ABI, functionName: "decimals" as const },
    { address: asset.navFeed, abi: CHAINLINK_FEED_ABI, functionName: "latestRoundData" as const },
  ];
}

function decodeAssetSlice(
  asset: B20AssetMeta,
  slice: readonly unknown[],
  fetchedAtMs: number,
): B20TelemetryRecord {
  const onchainSymbol = slice[0] as string;
  const decimals = Number(slice[1] as number | bigint);
  const rawSupply = slice[2] as bigint;
  const uiSupply = slice[3] as bigint;
  const multiplierWad = slice[4] as bigint;
  const pausedFeatures = (slice[5] as readonly number[]).map(Number);
  const isTransfersPaused = slice[6] as boolean;
  const feedDecimals = Number(slice[7] as number | bigint);
  const round = slice[8] as readonly [bigint, bigint, bigint, bigint, bigint];

  const rawAnswer = round[1] > 0n ? round[1] : 0n;
  const updatedAtSec = Number(round[3]);
  const navAgeSeconds = Math.max(0, Math.floor(fetchedAtMs / 1000) - updatedAtSec);
  const impliedShareRaw = (rawAnswer * WAD) / multiplierWad;
  const impliedSharePriceUsdc6 =
    (rawAnswer * WAD * 1_000_000n) / (multiplierWad * 10n ** BigInt(feedDecimals));
  const marketCapRaw = rawSupply * rawAnswer;

  return {
    ticker: asset.ticker,
    company: asset.company,
    address: asset.address,
    navFeed: asset.navFeed,
    onchainSymbol,
    decimals,
    rawSupply: rawSupply.toString(),
    rawShares: formatFixedDecimal(rawSupply, decimals, 4),
    uiSupply: uiSupply.toString(),
    uiShares: formatFixedDecimal(uiSupply, decimals, 4),
    multiplierWad: multiplierWad.toString(),
    multiplierFormatted: formatFixedDecimal(multiplierWad, 18, 8),
    corporateActionDetected: multiplierWad !== WAD,
    driftBps: formatDriftBps(multiplierWad),
    pausedFeatures,
    isTransfersPaused,
    tokenNavUsd: formatFixedDecimal(rawAnswer, feedDecimals, 4),
    impliedSharePriceUsd: formatFixedDecimal(impliedShareRaw, feedDecimals, 4),
    impliedSharePriceUsdc6: impliedSharePriceUsdc6.toString(),
    marketCapUsd: formatFixedDecimal(marketCapRaw, decimals + feedDecimals, 2),
    navUpdatedAt: new Date(updatedAtSec * 1000).toISOString(),
    navAgeSeconds,
    navStatus: classifyNavStatus(navAgeSeconds),
    fetchedAt: new Date(fetchedAtMs).toISOString(),
  };
}

export async function fetchTickerTelemetry(
  ticker: string,
  rpcUrl = BASE_MAINNET_RPC,
): Promise<B20TelemetryRecord> {
  const asset = findB20Asset(ticker);
  if (!asset) {
    throw new Error(`Unsupported B20 ticker: ${ticker}`);
  }
  const client = createBaseMainnetClient(rpcUrl);
  const results = await client.multicall({
    contracts: buildAssetContracts(asset),
    allowFailure: false,
  });
  return decodeAssetSlice(asset, results, Date.now());
}

export async function fetchAllB20Telemetry(
  rpcUrl = BASE_MAINNET_RPC,
): Promise<B20TelemetryRecord[]> {
  const client = createBaseMainnetClient(rpcUrl);
  const contracts = B20_MAINNET_ASSETS.flatMap(buildAssetContracts);
  const results = await client.multicall({
    contracts,
    allowFailure: false,
  });
  const fetchedAtMs = Date.now();

  return B20_MAINNET_ASSETS.map((asset, i) => {
    const start = i * CALLS_PER_ASSET;
    return decodeAssetSlice(asset, results.slice(start, start + CALLS_PER_ASSET), fetchedAtMs);
  });
}
