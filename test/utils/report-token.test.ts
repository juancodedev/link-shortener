import { describe, it, expect } from "vitest";
import {
  generateReportToken,
  isReportToken,
  REPORT_TOKEN_LENGTH,
} from "../../src/utils/report-token";

// ---------------------------------------------------------------------------
// The opaque token behind `/informe/<token>`: a bearer credential for one
// business's aggregate report. It is the only thing protecting the page, so it
// must be unguessable (24 random bytes = 192 bits) and URL-safe.
// ---------------------------------------------------------------------------

describe("generateReportToken", () => {
  it("returns a 32-character base64url token", () => {
    const token = generateReportToken();

    expect(token).toHaveLength(REPORT_TOKEN_LENGTH);
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(token).not.toContain("=");
    expect(token).not.toContain("+");
    expect(token).not.toContain("/");
  });

  it("never repeats across many draws", () => {
    const seen = new Set(Array.from({ length: 200 }, () => generateReportToken()));
    expect(seen.size).toBe(200);
  });
});

describe("isReportToken", () => {
  it("accepts a generated token", () => {
    expect(isReportToken(generateReportToken())).toBe(true);
  });

  it.each([
    ["empty", ""],
    ["short", "abc"],
    ["too long", "a".repeat(33)],
    ["a plus", "a".repeat(31) + "+"],
    ["a slash", "a".repeat(31) + "/"],
    ["padding", "a".repeat(31) + "="],
    ["traversal", "../" + "a".repeat(29)],
    ["spaces", " ".repeat(32)],
    ["non-string-like characters", "a".repeat(31) + "ñ"],
  ])("rejects %s", (_name, value) => {
    expect(isReportToken(value)).toBe(false);
  });
});
