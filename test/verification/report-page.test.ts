import { describe, it, expect, vi, beforeEach } from "vitest";
import { createApp } from "../../src/router";
import { withClient } from "../../src/db/client";

vi.mock("../../src/db/client", () => ({ withClient: vi.fn() }));

const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const BUSINESS_ID = "business-uuid-1";
const TENANT_ID = "tenant-uuid-secret-1";
const SCHEMA_NAME = "tenant_a7f3";
const env: any = {
  SHORT_URL_DOMAIN: "short.link", SUPABASE_JWT_SECRET: "test-secret",
  SUPABASE_URL: "https://test.supabase.co", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "service",
  SHORT_URL_CACHE: {}, TENANT_CACHE: {},
};
const executionCtx = { waitUntil: vi.fn(), passThroughOnException: vi.fn() };

type Opts = {
  business?: any | null;
  taps?: { recent: number | string; previous: number | string };
  actions?: { google_recent: number | string; google_previous: number | string; rated_recent: number | string; rating_sum_recent: number | string | null };
  snapshots?: { captured_on: string; total_reviews: number | string }[];
  fail?: "lookup" | "metrics";
};

function install(opts: Opts = {}) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const business = opts.business === undefined
    ? { id: BUSINESS_ID, name: "Café Central", is_active: true, tenant_id: TENANT_ID, schema_name: SCHEMA_NAME, tenant_active: true }
    : opts.business;
  vi.mocked(withClient).mockImplementation(async (_env: any, fn: any) =>
    fn({
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        let rows: unknown[] = [];
        if (sql.includes("b.report_token = $1")) {
          if (opts.fail === "lookup") throw new Error("db down");
          rows = business ? [business] : [];
        } else if (sql.includes("analytics.link_clicks")) {
          if (opts.fail === "metrics") throw new Error("db down");
          rows = [opts.taps ?? { recent: 0, previous: 0 }];
        } else if (sql.includes("analytics.tag_ratings")) {
          rows = [opts.actions ?? { google_recent: 0, google_previous: 0, rated_recent: 0, rating_sum_recent: null }];
        } else if (sql.includes("public.business_review_counts")) {
          rows = opts.snapshots ?? [];
        }
        return { rows, rowCount: rows.length };
      }),
    }),
  );
  return calls;
}

async function getReport(token = TOKEN, opts: Opts = {}) {
  const calls = install(opts);
  const res = await createApp(env).request(`/informe/${token}`, { method: "GET" }, env, executionCtx as any);
  return { res, html: await res.text(), calls };
}

const HAPPY: Opts = {
  taps: { recent: 34, previous: 26 },
  actions: { google_recent: 12, google_previous: 9, rated_recent: 5, rating_sum_recent: 21 },
  snapshots: [{ captured_on: "2026-12-01", total_reviews: 142 }, { captured_on: "2026-11-01", total_reviews: 128 }],
};

beforeEach(() => vi.clearAllMocks());

// S2 — public report page, privacy, aggregates
describe("S2 public report", () => {
  it("returns no-JS Spanish HTML with the required headers, meta and aggregates", async () => {
    const { res, html } = await getReport(TOKEN, HAPPY);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/text\/html/);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(html).toContain('<html lang="es">');
    expect(html).toContain('name="viewport"');
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/\son\w+=/i);
    expect(html).toContain("Informe mensual");
    expect(html).toContain("Café Central");
    expect(html).toContain("Toques y escaneos");
    expect(html).toContain('<p class="figure">34</p>');
    expect(html).toContain("8 más que los 30 días anteriores (26).");
    expect(html).toContain("Eligieron Google");
    expect(html).toContain('<p class="figure">12</p>');
    expect(html).toContain("3 más que los 30 días anteriores (9).");
    expect(html).toContain("Reseñas nuevas en Google");
    expect(html).toContain('<p class="figure">+14</p>');
    expect(html).toContain("Entre el 1 nov 2026 y el 1 dic 2026");
    expect(html).toContain("total en tu ficha: 142");
    expect(html).toContain("Promedio de estrellas");
    expect(html).toContain('<p class="figure">4,2</p>');
    expect(html).toContain("Según 5 calificaciones en los últimos 30 días.");
  });

  it("never leaks token, tenant/business/location ids, schema, comments/contacts or admin links", async () => {
    const { html, calls } = await getReport(TOKEN, HAPPY);
    for (const secret of [TOKEN, TENANT_ID, BUSINESS_ID, SCHEMA_NAME, "tag_feedback", "customer_contact", "customer_phone", "comment"]) {
      expect(html, `leaked ${secret}`).not.toContain(secret);
    }
    for (const forbidden of ["/dashboard", "/login", "/api/", "href="]) {
      expect(html).not.toContain(forbidden);
    }
    for (const call of calls) {
      expect(call.sql).not.toContain("tag_feedback");
      expect(call.sql).not.toContain("comment");
      expect(call.sql).not.toContain("customer_contact");
    }
    const taps = calls.find((c) => c.sql.includes("analytics.link_clicks"))!;
    expect(taps.sql).toContain(`"${SCHEMA_NAME}"."links"`);
    expect(taps.sql).toContain("JOIN public.locations loc ON loc.id = l.location_id");
    expect(taps.params).toEqual([TENANT_ID, BUSINESS_ID, "30 days", "60 days"]);
    const actions = calls.find((c) => c.sql.includes("analytics.tag_ratings"))!;
    expect(actions.sql).toContain("action_taken = 'google_redirect'");
    expect(actions.params).toEqual([TENANT_ID, BUSINESS_ID, "30 days", "60 days"]);
    expect(calls.find((c) => c.sql.includes("public.business_review_counts"))!.params).toEqual([BUSINESS_ID, TENANT_ID]);
  });

  it("escapes the business name everywhere", async () => {
    const evil = '<script>alert(1)</script> & "x"';
    const { html } = await getReport(TOKEN, {
      ...HAPPY,
      business: { id: BUSINESS_ID, name: evil, is_active: true, tenant_id: TENANT_ID, schema_name: SCHEMA_NAME, tenant_active: true },
    });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;");
  });

  it("renders the same generic 404 for unknown, inactive-business and inactive-tenant tokens without echoing the token", async () => {
    const bodies: string[] = [];
    for (const opts of [
      { business: null },
      { business: { id: BUSINESS_ID, name: "Café Central", is_active: false, tenant_id: TENANT_ID, schema_name: SCHEMA_NAME, tenant_active: true } },
      { business: { id: BUSINESS_ID, name: "Café Central", is_active: true, tenant_id: TENANT_ID, schema_name: SCHEMA_NAME, tenant_active: false } },
    ]) {
      const { res, html, calls } = await getReport(TOKEN, opts);
      expect(res.status).toBe(404);
      expect(calls).toHaveLength(1);
      expect(html).toContain("No encontramos este informe");
      expect(html).not.toContain(TOKEN);
      expect(html).not.toContain("Café Central");
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
      expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
      bodies.push(html);
    }
    expect(new Set(bodies).size).toBe(1);
  });

  it.each([
    ["short", "abc"],
    ["33 chars", "a".repeat(33)],
    ["plus", `${"a".repeat(31)}+`],
    ["padding", `${"a".repeat(31)}=`],
    ["traversal", "..%2F..%2Fetc%2Fpasswd"],
    ["unicode", encodeURIComponent("a".repeat(31) + "ñ")],
  ])("returns a generic 404 for %s token without touching the DB", async (_name, token) => {
    const { res, html, calls } = await getReport(token, HAPPY);
    expect(res.status).toBe(404);
    expect(calls).toHaveLength(0);
    expect(html).toContain("No encontramos este informe");
    expect(html).not.toContain(token);
  });

  it("returns a generic 503 without leaking the token when the DB fails", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const fail of ["lookup", "metrics"] as const) {
      const { res, html } = await getReport(TOKEN, { ...HAPPY, fail });
      expect(res.status).toBe(503);
      expect(html).toContain("No pudimos cargar el informe");
      expect(html).not.toContain(TOKEN);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
    }
    spy.mockRestore();
  });
});

// S2/S3 — rating floor, comparisons, review readings
describe("S2/S3 report sections", () => {
  it("withholds the rating average below 5 and shows it at exactly 5", async () => {
    const below = await getReport(TOKEN, { ...HAPPY, actions: { google_recent: 0, google_previous: 0, rated_recent: 4, rating_sum_recent: 20 } });
    expect(below.html).toContain("4 calificaciones en los últimos 30 días");
    expect(below.html).toContain("con menos de 5 no publicamos un promedio");
    expect(below.html).not.toContain("5,0");
    const one = await getReport(TOKEN, { ...HAPPY, actions: { google_recent: 0, google_previous: 0, rated_recent: 1, rating_sum_recent: 4 } });
    expect(one.html).toContain("1 calificación en los últimos 30 días");
    const none = await getReport(TOKEN, { ...HAPPY, actions: { google_recent: 0, google_previous: 0, rated_recent: 0, rating_sum_recent: null } });
    expect(none.html).toContain("Todavía no hay calificaciones en la pantalla de reseña.");
    const at = await getReport(TOKEN, { ...HAPPY, actions: { google_recent: 0, google_previous: 0, rated_recent: 5, rating_sum_recent: 25 } });
    expect(at.html).toContain('<p class="figure">5,0</p>');
  });

  it("renders zero/equal comparisons and review-reading states", async () => {
    const zero = await getReport(TOKEN, { ...HAPPY, taps: { recent: 0, previous: 0 } });
    expect(zero.html).toContain("Sin movimientos en los últimos 30 días.");
    const equal = await getReport(TOKEN, { ...HAPPY, taps: { recent: 4, previous: 4 } });
    expect(equal.html).toContain("Igual que los 30 días anteriores (4).");
    const down = await getReport(TOKEN, { ...HAPPY, taps: { recent: 3, previous: 5 } });
    expect(down.html).toContain("2 menos que los 30 días anteriores (5).");

    const noReadings = await getReport(TOKEN, { ...HAPPY, snapshots: [] });
    expect(noReadings.html).toContain("Aún no hay mediciones de reseñas en Google.");

    const single = await getReport(TOKEN, { ...HAPPY, snapshots: [{ captured_on: "2026-12-01", total_reviews: 142 }] });
    expect(single.html).toContain('<p class="figure">142</p>');
    expect(single.html).toContain("Reseñas en tu ficha de Google al 1 dic 2026.");
    expect(single.html).not.toMatch(/<p class="figure">\+\d+<\/p>/);

    const close = await getReport(TOKEN, {
      ...HAPPY,
      snapshots: [{ captured_on: "2026-12-31", total_reviews: 150 }, { captured_on: "2026-12-12", total_reviews: 140 }],
    });
    expect(close.html).not.toContain("+10");

    const qualified = await getReport(TOKEN, {
      ...HAPPY,
      snapshots: [
        { captured_on: "2026-12-31", total_reviews: 150 },
        { captured_on: "2026-12-25", total_reviews: 148 },
        { captured_on: "2026-12-11", total_reviews: 140 },
      ],
    });
    expect(qualified.html).toContain('<p class="figure">+10</p>');
    expect(qualified.html).toContain("Entre el 11 dic 2026 y el 31 dic 2026");
    expect(qualified.html).toContain("total en tu ficha: 150");

    const flat = await getReport(TOKEN, {
      ...HAPPY,
      snapshots: [{ captured_on: "2026-12-31", total_reviews: 150 }, { captured_on: "2026-12-11", total_reviews: 150 }],
    });
    expect(flat.html).toContain('<p class="figure">0</p>');
  });
});
