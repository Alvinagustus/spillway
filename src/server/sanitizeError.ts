/**
 * Redacts RPC URLs and sensitive query parameters before returning error details to API clients.
 */
export function sanitizePublicError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/https?:\/\/[^\s"'`)\]]+/gi, "[redacted-url]")
    .replace(/(?:api[_-]?key|token|secret)=[^\s&"'`]+/gi, "[redacted-param]")
    .slice(0, 220);
}
