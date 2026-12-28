// ---------------------------------------------------------------------------
// The token behind `/informe/<token>`: a bearer credential for one business's
// aggregate monthly report.
//
// 24 random bytes (192 bits) rendered as unpadded base64url — 32 URL-safe
// characters. That is unguessable enough to be the only thing protecting the
// page, since the report has no login by design. The same token travels in a
// URL, so no `+`, `/` or `=` that would need encoding.
//
// Stored as-is in `public.businesses.report_token` so the dashboard can show
// and copy the link again later; rotating replaces the value and the old URL
// stops resolving.
// ---------------------------------------------------------------------------

/** Random bytes behind one token: 24 bytes = 192 bits of entropy. */
export const REPORT_TOKEN_BYTES = 24;

/** Length of the base64url token without padding: ceil(24 * 4 / 3) = 32. */
export const REPORT_TOKEN_LENGTH = 32;

const REPORT_TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;

/** Generates a new opaque report token. */
export function generateReportToken(): string {
  const bytes = new Uint8Array(REPORT_TOKEN_BYTES);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * True when `value` has the exact shape of a generated token.
 *
 * Checked before touching Postgres so a random path suffix never costs a
 * query and no other string can reach the lookup.
 */
export function isReportToken(value: string): boolean {
  return REPORT_TOKEN_RE.test(value);
}
