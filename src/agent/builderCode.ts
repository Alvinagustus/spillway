import { Attribution } from "ox/erc8021";
import type { Address, Hex } from "viem";

const BASE_BUILDER_CODE_API = "https://api.base.dev/v1/agents/builder-codes";
const FALLBACK_BUILDER_CODE = "bc_spillway";

export interface AgentAttribution {
  builderCode: string;
  dataSuffix: Hex;
}

export function buildErc8021Suffix(builderCode: string): Hex {
  return Attribution.toDataSuffix({ codes: [builderCode] });
}

export function extractErc8021Codes(calldata: Hex): readonly string[] {
  const parsed = Attribution.fromData(calldata);
  return parsed?.codes ?? [];
}

export function hasErc8021Suffix(calldata: Hex): boolean {
  return extractErc8021Codes(calldata).length > 0;
}

/**
 * Resolves the agent's Base Builder Code (explicit -> env -> api.base.dev -> fallback)
 * and builds its ERC-8021 calldata attribution suffix.
 */
export async function resolveAgentBuilderCode(
  walletAddress: Address,
  explicitCode?: string,
): Promise<AgentAttribution> {
  const configured = explicitCode?.trim() || process.env.BASE_BUILDER_CODE?.trim();
  if (configured) {
    return { builderCode: configured, dataSuffix: buildErc8021Suffix(configured) };
  }

  try {
    const res = await fetch(BASE_BUILDER_CODE_API, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ walletAddress }),
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const json = (await res.json()) as { builderCode?: string };
      if (json.builderCode) {
        return {
          builderCode: json.builderCode,
          dataSuffix: buildErc8021Suffix(json.builderCode),
        };
      }
    }
  } catch {
    // Fall through to deterministic offline fallback
  }

  return {
    builderCode: FALLBACK_BUILDER_CODE,
    dataSuffix: buildErc8021Suffix(FALLBACK_BUILDER_CODE),
  };
}
