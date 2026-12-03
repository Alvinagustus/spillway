import { createPublicClient, formatUnits, http, parseAbi } from "viem";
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

const WAD = 10n ** 18n;
const CALLS_PER_ASSET = 7;

export interface B20TelemetryRecord {
  ticker: string;
  company: string;
  address: string;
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
  fetchedAt: string;
}

export function createBaseMainnetClient(rpcUrl = BASE_MAINNET_RPC) {
  return createPublicClient({
    chain: base,
    transport: http(rpcUrl, { timeout: 15_000, retryCount: 2 }),
  });
}

function formatFixedDecimal(raw: bigint, decimals: number, fractionDigits: number): string {
  const full = formatUnits(raw, decimals);
  const [intPart, fracPart = ""] = full.split(".");
  if (fractionDigits === 0) return intPart;
  return `${intPart}.${fracPart.padEnd(fractionDigits, "0").slice(0, fractionDigits)}`;
}

function formatDriftBps(multiplierWad: bigint): string {
  const diff = multiplierWad >= WAD ? multiplierWad - WAD : WAD - multiplierWad;
  // 1 bps = 1e14 in 18-dec WAD; scale by 100 for 2 decimal places -> divide by 1e12
  const hundredthsBps = diff / 10n ** 12n;
  return formatFixedDecimal(hundredthsBps, 2, 2);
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
  ];
}

function decodeAssetSlice(
  asset: B20AssetMeta,
  slice: readonly unknown[],
  fetchedAt: string,
): B20TelemetryRecord {
  const onchainSymbol = slice[0] as string;
  const decimals = Number(slice[1] as number | bigint);
  const rawSupply = slice[2] as bigint;
  const uiSupply = slice[3] as bigint;
  const multiplierWad = slice[4] as bigint;
  const pausedFeatures = (slice[5] as readonly number[]).map(Number);
  const isTransfersPaused = slice[6] as boolean;

  return {
    ticker: asset.ticker,
    company: asset.company,
    address: asset.address,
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
    fetchedAt,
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
  return decodeAssetSlice(asset, results, new Date().toISOString());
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
  const fetchedAt = new Date().toISOString();

  return B20_MAINNET_ASSETS.map((asset, i) => {
    const start = i * CALLS_PER_ASSET;
    return decodeAssetSlice(asset, results.slice(start, start + CALLS_PER_ASSET), fetchedAt);
  });
}
