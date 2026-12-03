import type { Address } from "viem";

export const BASE_MAINNET_RPC = "https://mainnet.base.org";
export const BASE_SEPOLIA_RPC = "https://sepolia.base.org";
export const BASE_SEPOLIA_USDC: Address = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
export const BASE_MAINNET_POLICY_REGISTRY: Address = "0x8453000000000000000000000000000000000002";

export interface B20AssetMeta {
  ticker: string;
  company: string;
  address: Address;
}

export const B20_MAINNET_ASSETS: readonly B20AssetMeta[] = [
  { ticker: "NVDAc", company: "NVIDIA", address: "0xb20000000000000000000078ee7ce2fE4908108C" },
  { ticker: "METAc", company: "Meta", address: "0xb2000000000000000000008bC8786B856E61707C" },
  { ticker: "AAPLc", company: "Apple", address: "0xb200000000000000000000C2e324d24d7eEcd1fb" },
  { ticker: "GOOGLc", company: "Alphabet", address: "0xb2000000000000000000002D0BA3164cc74f58B7" },
  { ticker: "AMZNc", company: "Amazon", address: "0xb200000000000000000000d9192b6B456483C2E8" },
  { ticker: "MSFTc", company: "Microsoft", address: "0xB200000000000000000000Ab99cFa739E253872B" },
  { ticker: "MSTRc", company: "Strategy", address: "0xb2000000000000000000004884b426556b92883d" },
  { ticker: "SNDKc", company: "SanDisk", address: "0xb200000000000000000000397293Cb8cda9a10c5" },
  { ticker: "SPCXc", company: "SpaceX", address: "0xb2000000000000000000007b9fcbd005511aCBd5" },
  { ticker: "TSLAc", company: "Tesla", address: "0xb2000000000000000000001e800a7f5189430cD0" },
] as const;

export function findB20Asset(ticker: string): B20AssetMeta | undefined {
  const normalized = ticker.trim().toLowerCase();
  return B20_MAINNET_ASSETS.find((a) => a.ticker.toLowerCase() === normalized);
}
