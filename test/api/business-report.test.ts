import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  createBusinessReportLink,
  deleteBusinessReportLink,
  saveBusinessReviewCount,
} from "../../src/api/business-report";
import { withClient } from "../../src/db/client";
import { ValidationError, NotFoundError } from "../../src/middleware/error";

// ---------------------------------------------------------------------------
// The operator's side of the shared report link:
//   POST   /api/businesses/:id/report-link    create (or rotate with rotate:true)
//   DELETE /api/businesses/:id/report-link    remove
//   POST   /api/businesses/:id/review-counts  monthly Google review total
//
// Every query filters on `tenant_id`: a business id that is a valid uuid is
// still not necessarily one of yours.
// ---------------------------------------------------------------------------

vi.mock("../../src/db/client", () => ({ withClient: vi.fn() }));

const TENANT = {
  tenantSlug: "cards",
  schemaName: "tenant_a7f3",
  tenantId: "tenant-uuid",
  tenantSalt: "salt",
};

const BUSINESS_ID = "55555555-5555-4555-8555-555555555555";

function mockContext(body?: unknown, params?: Record<string, string>) {
  const jsonFn = vi.fn().mockImplementation(
    (b: unknown, s: number) => new Response(JSON.stringify(b), { status: s }),
  );
  return {
    c: {
      req: {
        json: vi.fn().mockImplementation(async () => {
          if (body === undefined) throw new SyntaxError("Unexpected end of JSON input");
          return body;
        }),
        param: vi.fn().mockImplementation((n: string) => params?.[n] ?? ""),
      },
      env: {} as any,
      json: jsonFn,
      get: vi.fn().mockImplementation((k: string) => (k === "tenant" ? TENANT : undefined)),
    },
    jsonFn,
  };
}

function mockDb(handler: (sql: string, params: unknown[]) => unknown[]) {
  const calls: { sql: string; params: unknown[] }[] = [];
  vi.mocked(withClient).mockImplementation(async (_env: any, fn: any) =>
    fn({
      query: vi.fn().mockImplementation(async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        const rows = handler(sql, params);
        return { rows, rowCount: rows.length };
      }),
    }),
  );
  return calls;
}

describe("POST /api/businesses/:id/report-link", () => {
  beforeEach(() => vi.clearAllMocks());

  it("creates the link only when missing, never replacing an existing token", async () => {
    const calls = mockDb(() => [{ report_token: "A".repeat(32) }]);

    const { c, jsonFn } = mockContext({}, { id: BUSINESS_ID });
    await createBusinessReportLink(c as any, vi.fn() as any);

    expect(calls[0]!.sql).toMatch(/UPDATE public\.businesses/);
    expect(calls[0]!.sql).toMatch(/SET report_token = COALESCE\(report_token, \$1\)/);
    expect(calls[0]!.sql).toMatch(/WHERE id = \$2 AND tenant_id = \$3/);
    expect(calls[0]!.params[1]).toBe(BUSINESS_ID);
    expect(calls[0]!.params[2]).toBe("tenant-uuid");
    expect(jsonFn.mock.calls[0]![0]).toEqual({ report_token: "A".repeat(32) });
  });

  it("rotates the token on request, invalidating the previous link", async () => {
    const calls = mockDb(() => [{ report_token: "B".repeat(32) }]);

    const { c, jsonFn } = mockContext({ rotate: true }, { id: BUSINESS_ID });
    await createBusinessReportLink(c as any, vi.fn() as any);

    expect(calls[0]!.sql).toMatch(/SET report_token = \$1/);
    expect(calls[0]!.sql).not.toContain("COALESCE");
    expect(calls[0]!.params[0]).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(jsonFn.mock.calls[0]![0]).toEqual({ report_token: "B".repeat(32) });
  });

  it("404s a business the tenant does not own", async () => {
    mockDb(() => []);

    const { c } = mockContext({}, { id: BUSINESS_ID });
    await expect(createBusinessReportLink(c as any, vi.fn() as any)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("404s an id that is not a uuid, without reaching Postgres", async () => {
    const calls = mockDb(() => []);

    const { c } = mockContext({}, { id: "not-a-uuid" });
    await expect(createBusinessReportLink(c as any, vi.fn() as any)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(calls).toHaveLength(0);
  });

  it("rejects a non-boolean rotate and a malformed body", async () => {
    const calls = mockDb(() => []);

    await expect(
      createBusinessReportLink(mockContext({ rotate: "yes" }, { id: BUSINESS_ID }).c as any, vi.fn() as any),
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      createBusinessReportLink(mockContext(undefined, { id: BUSINESS_ID }).c as any, vi.fn() as any),
    ).rejects.toBeInstanceOf(ValidationError);

    expect(calls).toHaveLength(0);
  });
});

describe("DELETE /api/businesses/:id/report-link", () => {
  beforeEach(() => vi.clearAllMocks());

  it("clears the token for the tenant's business", async () => {
    const calls = mockDb(() => [{ id: BUSINESS_ID }]);

    const { c, jsonFn } = mockContext(undefined, { id: BUSINESS_ID });
    await deleteBusinessReportLink(c as any, vi.fn() as any);

    expect(calls[0]!.sql).toMatch(/UPDATE public\.businesses/);
    expect(calls[0]!.sql).toMatch(/SET report_token = NULL/);
    expect(calls[0]!.sql).toMatch(/WHERE id = \$1 AND tenant_id = \$2/);
    expect(calls[0]!.params).toEqual([BUSINESS_ID, "tenant-uuid"]);
    expect(jsonFn.mock.calls[0]![0]).toEqual({ ok: true });
  });

  it("404s a business the tenant does not own", async () => {
    mockDb(() => []);
    const { c } = mockContext(undefined, { id: BUSINESS_ID });
    await expect(deleteBusinessReportLink(c as any, vi.fn() as any)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("404s an id that is not a uuid, without reaching Postgres", async () => {
    const calls = mockDb(() => []);
    const { c } = mockContext(undefined, { id: "x" });
    await expect(deleteBusinessReportLink(c as any, vi.fn() as any)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(calls).toHaveLength(0);
  });
});

describe("POST /api/businesses/:id/review-counts", () => {
  beforeEach(() => vi.clearAllMocks());

  it("upserts today's reading for the tenant's business using the Chile calendar day", async () => {
    const calls = mockDb(() => [{ captured_on: "2026-12-27", total_reviews: 142 }]);

    const { c, jsonFn } = mockContext({ total: 142 }, { id: BUSINESS_ID });
    await saveBusinessReviewCount(c as any, vi.fn() as any);

    expect(calls[0]!.sql).toMatch(/INSERT INTO public\.business_review_counts/);
    expect(calls[0]!.sql).toMatch(/\(NOW\(\) AT TIME ZONE \$1\)::date/);
    expect(calls[0]!.sql).toMatch(/WHERE b\.id = \$3 AND b\.tenant_id = \$4/);
    expect(calls[0]!.sql).toMatch(/ON CONFLICT \(business_id, captured_on\)/);
    expect(calls[0]!.sql).toMatch(/DO UPDATE SET total_reviews = EXCLUDED\.total_reviews/);
    expect(calls[0]!.params).toEqual(["America/Santiago", 142, BUSINESS_ID, "tenant-uuid"]);
    expect(jsonFn.mock.calls[0]![0]).toEqual({ captured_on: "2026-12-27", total_reviews: 142 });
  });

  it("404s a business the tenant does not own", async () => {
    mockDb(() => []);
    const { c } = mockContext({ total: 10 }, { id: BUSINESS_ID });
    await expect(saveBusinessReviewCount(c as any, vi.fn() as any)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("404s an id that is not a uuid, without reaching Postgres", async () => {
    const calls = mockDb(() => []);
    const { c } = mockContext({ total: 10 }, { id: "business" });
    await expect(saveBusinessReviewCount(c as any, vi.fn() as any)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(calls).toHaveLength(0);
  });

  it.each([
    ["a negative total", { total: -1 }],
    ["a fractional total", { total: 1.5 }],
    ["a string total", { total: "142" }],
    ["a missing total", {}],
    ["null", { total: null }],
  ])("rejects %s", async (_name, body) => {
    const calls = mockDb(() => []);
    const { c } = mockContext(body, { id: BUSINESS_ID });
    await expect(saveBusinessReviewCount(c as any, vi.fn() as any)).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(calls).toHaveLength(0);
  });

  it("rejects a malformed body", async () => {
    const calls = mockDb(() => []);
    const { c } = mockContext(undefined, { id: BUSINESS_ID });
    await expect(saveBusinessReviewCount(c as any, vi.fn() as any)).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(calls).toHaveLength(0);
  });
});
