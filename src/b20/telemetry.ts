import { createPublicClient, http, parseAbi } from "viem";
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
  "function multiplier() view returns (uint256)",
]);

const WAD = 10n ** 18n;

export interface B20TelemetryRecord {
  ticker: string;
  company: string;
  address: string;
  onchainSymbol: string;
  decimals: number;
  rawSupply: string;
  rawShares: number;
  multiplierWad: string;
  multiplierFloat: number;
  uiShares: number;
  corporateActionDetected: boolean;
  driftBps: number;
  fetchedAt: string;
}

export function createBaseMainnetClient(rpcUrl = BASE_MAINNET_RPC) {
  return createPublicClient({
    chain: base,
    transport: http(rpcUrl, { timeout: 15_000 }),
  });
}

export async function fetchB20AssetTelemetry(
  asset: B20AssetMeta,
  client = createBaseMainnetClient(),
): Promise<B20TelemetryRecord> {
  const [onchainSymbol, decimals, rawSupply, multiplierWad] = await Promise.all([
    client.readContract({ address: asset.address, abi: B20_READ_ABI, functionName: "symbol" }),
    client.readContract({ address: asset.address, abi: B20_READ_ABI, functionName: "decimals" }),
    client.readContract({ address: asset.address, abi: B20_READ_ABI, functionName: "totalSupply" }),
    client.readContract({ address: asset.address, abi: B20_READ_ABI, functionName: "multiplier" }),
  ]);

  const scale = 10 ** Number(decimals);
  const rawShares = Number(rawSupply) / scale;
  const multiplierFloat = Number(multiplierWad) / 1e18;
  const uiShares = rawShares * multiplierFloat;
  const diff = multiplierWad >= WAD ? multiplierWad - WAD : WAD - multiplierWad;
  const driftBps = Number(diff / 10n ** 14n);

  return {
    ticker: asset.ticker,
    company: asset.company,
    address: asset.address,
    onchainSymbol,
    decimals: Number(decimals),
    rawSupply: rawSupply.toString(),
    rawShares: Number(rawShares.toFixed(4)),
    multiplierWad: multiplierWad.toString(),
    multiplierFloat: Number(multiplierFloat.toFixed(8)),
    uiShares: Number(uiShares.toFixed(4)),
    corporateActionDetected: multiplierWad !== WAD,
    driftBps,
    fetchedAt: new Date().toISOString(),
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
  return fetchB20AssetTelemetry(asset, createBaseMainnetClient(rpcUrl));
}

export async function fetchAllB20Telemetry(
  rpcUrl = BASE_MAINNET_RPC,
): Promise<B20TelemetryRecord[]> {
  const client = createBaseMainnetClient(rpcUrl);
  return Promise.all(B20_MAINNET_ASSETS.map((asset) => fetchB20AssetTelemetry(asset, client)));
}
