export const NON_US_DISCLOSURE =
  "Informational telemetry only; not investment advice. Coinbase Tokenized Stocks on Base are offered under Regulation S exclusively to eligible non-US persons and confer zero shareholder voting rights.";

export function enforceNonUsExecution(request: Request, chainId = 8453): Response | null {
  // Testnet execution uses MockUSDC & B20SpecToken (not real securities); keep demo open to all judges including US.
  if (chainId !== 8453) {
    return null;
  }

  const country = (request.headers.get("x-vercel-ip-country")?.trim() || "").toUpperCase();

  if (!country || country === "US") {
    return Response.json(
      {
        error: "Restricted Jurisdiction",
        reason:
          !country
            ? "Missing verified edge jurisdiction header (x-vercel-ip-country); Base mainnet Reg S execution fails closed when jurisdiction cannot be verified."
            : "Coinbase Tokenized Stocks on Base mainnet are offered under Regulation S exclusively to eligible non-US persons.",
        complianceNotice: NON_US_DISCLOSURE,
      },
      { status: 451 },
    );
  }
  return null;
}
