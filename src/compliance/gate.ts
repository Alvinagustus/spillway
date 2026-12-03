export const NON_US_DISCLOSURE =
  "Informational telemetry only; not investment advice. Coinbase Tokenized Stocks on Base are offered under Regulation S exclusively to eligible non-US persons and confer zero shareholder voting rights.";

export function enforceNonUsExecution(request: Request): Response | null {
  const country = (
    request.headers.get("x-vercel-ip-country") ??
    request.headers.get("x-spillway-country") ??
    ""
  )
    .trim()
    .toUpperCase();

  if (country === "US") {
    return Response.json(
      {
        error: "Restricted Jurisdiction",
        reason:
          "Execution is prohibited for US-based persons under Base Stocks Maxxing rules and Regulation S.",
        complianceNotice: NON_US_DISCLOSURE,
      },
      { status: 451 },
    );
  }
  return null;
}
