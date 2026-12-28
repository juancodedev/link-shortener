import { describe, it, expect, vi, beforeEach } from "vitest";
import { SignJWT } from "jose";
import migration from "../../supabase/migrations/00021_business_report_links.sql?raw";
import { createApp } from "../../src/router";
import { withClient } from "../../src/db/client";
import { generateReportToken, isReportToken } from "../../src/utils/report-token";
import { summarizeReviewSnapshots, SNAPSHOT_MIN_GAP_DAYS } from "../../src/analytics/business-report";
import { createBusiness } from "../../src/api/businesses";

vi.mock("../../src/db/client", () => ({ withClient: vi.fn() }));

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const BUSINESS_ID = "55555555-5555-4555-8555-555555555555";
const TOKEN = "A".repeat(32);
const env: any = {
  SHORT_URL_DOMAIN: "short.link",
  SUPABASE_JWT_SECRET: "test-secret",
  SUPABASE_URL: "https://test.supabase.co",
  SUPABASE_ANON_KEY: "anon",
  SUPABASE_SERVICE_ROLE_KEY: "service",
  SHORT_URL_CACHE: { get: vi.fn(async () => null), put: vi.fn(async () => {}) },
  TENANT_CACHE: { get: vi.fn(async () => null), put: vi.fn(async () => {}), delete: vi.fn(async () => {}) },
};
const executionCtx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() };

async function operatorJwt() {
  return new SignJWT({ email: "op@example.com" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject("user-uuid")
    .setAudience("authenticated")
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode("test-secret"));
}

type Call = { sql: string; params: unknown[] };

function installDb(opts: {
  update?: (sql: string, params: unknown[]) => unknown[];
  insertReview?: (sql: string, params: unknown[]) => unknown[];
  listRows?: () => unknown[];
} = {}) {
  const calls: Call[] = [];
  vi.mocked(withClient).mockImplementation(async (_env: any, fn: any) =>
    fn({
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        let rows: unknown[] = [];
        if (sql.includes("public.tenant_memberships")) {
          rows = [{ id: TENANT_ID, schema_name: "tenant_a7f3", subdomain: "cards", salt: "salt", role: "owner" }];
        } else if (opts.update && sql.includes("UPDATE public.businesses")) {
          rows = opts.update(sql, params);
        } else if (sql.includes("INSERT INTO public.business_review_counts")) {
          rows = opts.insertReview
            ? opts.insertReview(sql, params)
            : [{ captured_on: "2026-12-27", total_reviews: params[1] }];
        } else if (opts.listRows && sql.includes("FROM public.businesses b") && sql.includes("location_count")) {
          rows = opts.listRows();
        }
        return { rows, rowCount: rows.length };
      }),
    }),
  );
  return calls;
}

async function request(jwt: string | null, method: string, path: string, body?: string) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (jwt) headers.Authorization = `Bearer ${jwt}`;
  return createApp(env).request(path, { method, headers, body }, env, executionCtx as any);
}

beforeEach(() => vi.clearAllMocks());

// S1 — migration, token shape, link lifecycle
describe("S1 report link", () => {
  const sql = migration.split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");

  it("adds a nullable report_token with a unique partial index", () => {
    expect(sql).toMatch(/ALTER TABLE public\.businesses\s+ADD COLUMN IF NOT EXISTS report_token TEXT;/);
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS idx_businesses_report_token\s+ON public\.businesses \(report_token\)\s+WHERE report_token IS NOT NULL;/);
  });

  it("creates business_review_counts (cascade, non-negative, unique per business/day, RLS, bookkeeping 21)", () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.business_review_counts/);
    expect(sql).toMatch(/business_id\s+UUID NOT NULL\s+REFERENCES public\.businesses\(id\) ON DELETE CASCADE/);
    expect(sql).toMatch(/tenant_id\s+UUID NOT NULL\s+REFERENCES public\.tenants\(id\) ON DELETE CASCADE/);
    expect(sql).toMatch(/captured_on\s+DATE NOT NULL/);
    expect(sql).toMatch(/total_reviews INTEGER NOT NULL/);
    expect(sql).toMatch(/CHECK \(total_reviews >= 0\)/);
    expect(sql).toMatch(/UNIQUE \(business_id, captured_on\)/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/INSERT INTO public\._migrations \(version, name\)\s+VALUES \(21, '00021_business_report_links'\)/);
  });

  it("generates 24 random bytes as 32 unpadded base64url chars and rejects other shapes", () => {
    for (let i = 0; i < 40; i++) {
      const token = generateReportToken();
      expect(token).toHaveLength(32);
      expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
      expect(isReportToken(token)).toBe(true);
      const raw = atob(token.replace(/-/g, "+").replace(/_/g, "/"));
      expect(raw.length).toBe(24);
      expect(btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")).toBe(token);
    }
    for (const bad of ["", "a".repeat(31), "a".repeat(33), `${"a".repeat(31)}+`, `${"a".repeat(31)}/`, `${"a".repeat(31)}=`, "..%2F" + "a".repeat(28), " ".repeat(32), "a".repeat(31) + "ñ"]) {
      expect(isReportToken(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it("requires auth on all three operator routes", async () => {
    const calls = installDb();
    for (const [method, path, body] of [
      ["POST", `/api/businesses/${BUSINESS_ID}/report-link`, "{}"],
      ["DELETE", `/api/businesses/${BUSINESS_ID}/report-link`, undefined],
      ["POST", `/api/businesses/${BUSINESS_ID}/review-counts`, JSON.stringify({ total: 10 })],
    ] as const) {
      const res = await request(null, method, path, body ?? undefined);
      expect(res.status, `${method} ${path}`).toBe(401);
    }
    expect(calls).toHaveLength(0);
  });

  it("POST report-link creates only if missing (COALESCE, tenant scoped)", async () => {
    const calls = installDb({ update: () => [{ report_token: TOKEN }] });
    const res = await request(await operatorJwt(), "POST", `/api/businesses/${BUSINESS_ID}/report-link`, "{}");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ report_token: TOKEN });
    const update = calls.find((c) => c.sql.includes("UPDATE public.businesses"))!;
    expect(update.sql).toMatch(/SET report_token = COALESCE\(report_token, \$1\)/);
    expect(update.sql).toMatch(/WHERE id = \$2 AND tenant_id = \$3/);
    expect(update.params[1]).toBe(BUSINESS_ID);
    expect(update.params[2]).toBe(TENANT_ID);
    expect(update.params[0]).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });

  it("POST { rotate: true } replaces the token, tenant scoped", async () => {
    const calls = installDb({ update: (_sql, params) => [{ report_token: params[0] }] });
    const res = await request(await operatorJwt(), "POST", `/api/businesses/${BUSINESS_ID}/report-link`, JSON.stringify({ rotate: true }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { report_token: string };
    expect(body.report_token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const update = calls.find((c) => c.sql.includes("UPDATE public.businesses"))!;
    expect(update.sql).toMatch(/SET report_token = \$1\s+WHERE id = \$2 AND tenant_id = \$3/);
    expect(update.sql).not.toContain("COALESCE");
    expect(update.params).toEqual([body.report_token, BUSINESS_ID, TENANT_ID]);
  });

  it("rejects malformed JSON and non-boolean rotate without a write", async () => {
    const calls = installDb();
    const jwt = await operatorJwt();
    for (const body of ["{not json", JSON.stringify({ rotate: "yes" }), JSON.stringify({ rotate: 1 })]) {
      const res = await request(jwt, "POST", `/api/businesses/${BUSINESS_ID}/report-link`, body);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "invalid_request" });
    }
    expect(calls.filter((c) => c.sql.includes("UPDATE"))).toHaveLength(0);
  });

  it("POST/DELETE report-link return 404 without writing for non-uuid or foreign business", async () => {
    const calls = installDb({ update: () => [] });
    const jwt = await operatorJwt();
    let res = await request(jwt, "POST", "/api/businesses/not-a-uuid/report-link", "{}");
    expect(res.status).toBe(404);
    res = await request(jwt, "POST", `/api/businesses/${BUSINESS_ID}/report-link`, "{}");
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "not_found" });
    const update = calls.find((c) => c.sql.includes("UPDATE public.businesses"))!;
    expect(update.params[2]).toBe(TENANT_ID);
    res = await request(jwt, "DELETE", "/api/businesses/not-a-uuid/report-link");
    expect(res.status).toBe(404);
    res = await request(jwt, "DELETE", `/api/businesses/${BUSINESS_ID}/report-link`);
    expect(res.status).toBe(404);
  });

  it("DELETE clears only the tenant's business and returns ok", async () => {
    const calls = installDb({ update: () => [{ id: BUSINESS_ID }] });
    const res = await request(await operatorJwt(), "DELETE", `/api/businesses/${BUSINESS_ID}/report-link`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const update = calls.find((c) => c.sql.includes("UPDATE public.businesses"))!;
    expect(update.sql).toMatch(/SET report_token = NULL\s+WHERE id = \$1 AND tenant_id = \$2/);
    expect(update.params).toEqual([BUSINESS_ID, TENANT_ID]);
  });
});

// S3 — review counts route and delta selection
describe("S3 review counts", () => {
  it("upserts total per business and Chile day, tenant scoped, preserving zero", async () => {
    for (const total of [0, 1, 142]) {
      const calls = installDb({ insertReview: (_sql, params) => [{ captured_on: "2026-12-27", total_reviews: params[1] }] });
      const res = await request(await operatorJwt(), "POST", `/api/businesses/${BUSINESS_ID}/review-counts`, JSON.stringify({ total }));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ captured_on: "2026-12-27", total_reviews: total });
      const ins = calls.find((c) => c.sql.includes("INSERT INTO public.business_review_counts"))!;
      expect(ins.sql).toMatch(/\(NOW\(\) AT TIME ZONE \$1\)::date/);
      expect(ins.sql).toMatch(/WHERE b\.id = \$3 AND b\.tenant_id = \$4/);
      expect(ins.sql).toMatch(/ON CONFLICT \(business_id, captured_on\)\s+DO UPDATE SET total_reviews = EXCLUDED\.total_reviews/);
      expect(ins.params).toEqual(["America/Santiago", total, BUSINESS_ID, TENANT_ID]);
    }
  });

  it.each([
    ["negative", { total: -1 }],
    ["fractional", { total: 1.5 }],
    ["string", { total: "5" }],
    ["missing", {}],
    ["null", { total: null }],
    ["boolean", { total: true }],
  ])("rejects %s total with 400 and no write", async (_name, body) => {
    const calls = installDb();
    const res = await request(await operatorJwt(), "POST", `/api/businesses/${BUSINESS_ID}/review-counts`, JSON.stringify(body));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "invalid_request" });
    expect(calls.filter((c) => c.sql.includes("business_review_counts"))).toHaveLength(0);
  });

  it("returns 404 for another tenant's business", async () => {
    const calls = installDb({ insertReview: () => [] });
    const res = await request(await operatorJwt(), "POST", `/api/businesses/${BUSINESS_ID}/review-counts`, JSON.stringify({ total: 10 }));
    expect(res.status).toBe(404);
    expect(calls.find((c) => c.sql.includes("INSERT INTO public.business_review_counts"))!.params[3]).toBe(TENANT_ID);
  });

  it("picks the latest reading and the newest one >= 20 days older, skipping closer readings", () => {
    const s = (capturedOn: string, total: number) => ({ capturedOn, total });
    expect(SNAPSHOT_MIN_GAP_DAYS).toBe(20);
    expect(summarizeReviewSnapshots([])).toEqual({ latest: null, previous: null, added: null });
    expect(summarizeReviewSnapshots([s("2026-12-31", 0)])).toEqual({ latest: s("2026-12-31", 0), previous: null, added: null });
    expect(summarizeReviewSnapshots([s("2026-12-31", 150), s("2026-12-11", 140)]).added).toBe(10);
    const tooClose = summarizeReviewSnapshots([s("2026-12-31", 150), s("2026-12-12", 140)]);
    expect(tooClose.previous).toBeNull();
    expect(tooClose.added).toBeNull();
    const result = summarizeReviewSnapshots([
      s("2026-10-01", 100), s("2026-12-31", 150), s("2026-12-25", 148), s("2026-12-10", 140),
    ]);
    expect(result.latest).toEqual(s("2026-12-31", 150));
    expect(result.previous).toEqual(s("2026-12-10", 140));
    expect(result.added).toBe(10);
  });
});

// S4 — list fields plus baseline output preservation
describe("S4 GET /api/businesses", () => {
  it("returns report_token, review_total and review_total_date, preserving zero, tenant scoped", async () => {
    const calls = installDb({
      listRows: () => [
        { id: "biz-1", name: "Café Central", is_active: true, created_at: "2026-01-01", location_count: "2", report_token: TOKEN, review_total: "0", review_total_date: "2026-12-27" },
        { id: "biz-2", name: "Sabores", is_active: false, created_at: "2026-01-01", location_count: "0", report_token: null, review_total: null, review_total_date: null },
      ],
    });
    const res = await request(await operatorJwt(), "GET", "/api/businesses");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      businesses: [
        { id: "biz-1", name: "Café Central", is_active: true, location_count: 2, report_token: TOKEN, review_total: 0, review_total_date: "2026-12-27" },
        { id: "biz-2", name: "Sabores", is_active: false, location_count: 0, report_token: null, review_total: null, review_total_date: null },
      ],
    });
    const list = calls.find((c) => c.sql.includes("location_count"))!;
    expect(list.params).toEqual([TENANT_ID]);
    expect(list.sql).toContain("b.tenant_id = $1");
    expect(list.sql).toMatch(/LEFT JOIN LATERAL[\s\S]*ORDER BY c\.captured_on DESC[\s\S]*LIMIT 1/);
  });

  it("POST /api/businesses keeps the baseline response shape (no unrequested keys)", async () => {
    vi.mocked(withClient).mockImplementation(async (_env: any, fn: any) =>
      fn({
        query: vi.fn(async () => ({ rows: [{ id: "biz-1", name: "Café Central", is_active: true, created_at: "2026-01-01" }], rowCount: 1 })),
      }),
    );
    const json = vi.fn((body: unknown, status = 200) => new Response(JSON.stringify(body), { status }));
    const tenant = { tenantSlug: "cards", schemaName: "tenant_a7f3", tenantId: TENANT_ID, tenantSalt: "salt" };
    await createBusiness({ env, get: () => tenant, req: { json: async () => ({ name: "Café Central" }) }, json } as any);
    expect(json.mock.calls[0]).toEqual([{
      business: { id: "biz-1", name: "Café Central", is_active: true, location_count: 0 },
    }, 201]);
  });
});
