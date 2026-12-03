import type { Address } from "viem";

export const BASE_MAINNET_RPC = "https://mainnet.base.org";
export const BASE_SEPOLIA_RPC = "https://sepolia.base.org";
export const BASE_SEPOLIA_USDC: Address = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
export const BASE_MAINNET_POLICY_REGISTRY: Address = "0x8453000000000000000000000000000000000002";
export const BASE_MAINNET_ORACLE_REGISTRY: Address = "0x3f3E8cf41cdd3b1D118c16471aB0113DfDDd5CaD";

export interface B20AssetMeta {
  ticker: string;
  company: string;
  address: Address;
  navFeed: Address;
}

export const B20_MAINNET_ASSETS: readonly B20AssetMeta[] = [
  {
    ticker: "NVDAc",
    company: "NVIDIA",
    address: "0xb20000000000000000000078ee7ce2fE4908108C",
    navFeed: "0x04689a41629776563E6822F76f2e57D148d28513",
  },
  {
    ticker: "METAc",
    company: "Meta",
    address: "0xb2000000000000000000008bC8786B856E61707C",
    navFeed: "0x6526aE6797A76123638b863AeE4dD27Ba4E4b27D",
  },
  {
    ticker: "AAPLc",
    company: "Apple",
    address: "0xb200000000000000000000C2e324d24d7eEcd1fb",
    navFeed: "0x787f13dEa48Db0897CbCDD985de77809D837F988",
  },
  {
    ticker: "GOOGLc",
    company: "Alphabet",
    address: "0xb2000000000000000000002D0BA3164cc74f58B7",
    navFeed: "0x5bF49E0ffA937CE2FfF033c739aD7C634c4D34F2",
  },
  {
    ticker: "AMZNc",
    company: "Amazon",
    address: "0xb200000000000000000000d9192b6B456483C2E8",
    navFeed: "0x06A8E4b3aBB3B7543d8396FB2B763d22820cB295",
  },
  {
    ticker: "MSFTc",
    company: "Microsoft",
    address: "0xB200000000000000000000Ab99cFa739E253872B",
    navFeed: "0xeB10A6c9aa7E537aEd766C08c35Dae35B321b18c",
  },
  {
    ticker: "MSTRc",
    company: "Strategy",
    address: "0xb2000000000000000000004884b426556b92883d",
    navFeed: "0xB3cE282CD188b35DA0E38D8Bc7d58e33173D202a",
  },
  {
    ticker: "SNDKc",
    company: "SanDisk",
    address: "0xb200000000000000000000397293Cb8cda9a10c5",
    navFeed: "0x388b0dC46C0Fb05A74BeE0994fa5b02c6Fcca2eA",
  },
  {
    ticker: "SPCXc",
    company: "SpaceX",
    address: "0xb2000000000000000000007b9fcbd005511aCBd5",
    navFeed: "0x6A634B235903C4ad6376892180d6fF8612e3Fa68",
  },
  {
    ticker: "TSLAc",
    company: "Tesla",
    address: "0xb2000000000000000000001e800a7f5189430cD0",
    navFeed: "0xFaf869185383a24F8cb00e27BdA6b63B9905DCb4",
  },
] as const;

export function findB20Asset(ticker: string): B20AssetMeta | undefined {
  const normalized = ticker.trim().toLowerCase();
  return B20_MAINNET_ASSETS.find((a) => a.ticker.toLowerCase() === normalized);
}
