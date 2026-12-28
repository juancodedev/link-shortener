import { describe, it, expect, beforeEach, vi } from "vitest";
import { reportHandler } from "../../src/handlers/report";
import { withClient } from "../../src/db/client";

// ---------------------------------------------------------------------------
// GET /informe/<token> — the client-facing read-only monthly report.
//
// Public by token, aggregate-only, never indexed, never cached. The token is
// the credential: a miss or an inactive business is the same generic 404 and
// never echoes what was typed.
// ---------------------------------------------------------------------------

vi.mock("../../src/db/client", () => ({ withClient: vi.fn() }));

const TOKEN = "A".repeat(32);

const BUSINESS = {
  id: "business-uuid",
  name: "Café Central",
  is_active: true,
  tenant_id: "tenant-uuid",
  schema_name: "tenant_a7f3",
  tenant_active: true,
};

interface DbOptions {
  business?: typeof BUSINESS | null;
  taps?: { recent: number | string; previous: number | string };
  actions?: {
    google_recent: number | string;
    google_previous: number | string;
    rated_recent: number | string;
    rating_sum_recent: number | string | null;
  };
  snapshots?: { captured_on: string; total_reviews: number | string }[];
}

function mockReportDb(opts: DbOptions = {}) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const business = opts.business === undefined ? BUSINESS : opts.business;

  vi.mocked(withClient).mockImplementation(async (_env: any, fn: any) =>
    fn({
      query: vi.fn().mockImplementation(async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        let rows: unknown[] = [];
        if (sql.includes("public.businesses") && sql.includes("report_token")) {
          rows = business ? [business] : [];
        } else if (sql.includes("analytics.link_clicks")) {
          rows = [opts.taps ?? { recent: 0, previous: 0 }];
        } else if (sql.includes("analytics.tag_ratings")) {
          rows = [
            opts.actions ?? {
              google_recent: 0,
              google_previous: 0,
              rated_recent: 0,
              rating_sum_recent: null,
            },
          ];
        } else if (sql.includes("public.business_review_counts")) {
          rows = opts.snapshots ?? [];
        }
        return { rows, rowCount: rows.length };
      }),
    }),
  );

  return calls;
}

async function render(token = TOKEN) {
  const res = await reportHandler({
    req: { param: vi.fn().mockReturnValue(token) },
    env: {},
  } as any);
  return { res, html: await res.text() };
}

const HAPPY: DbOptions = {
  taps: { recent: 34, previous: 26 },
  actions: { google_recent: 12, google_previous: 9, rated_recent: 5, rating_sum_recent: 21 },
  snapshots: [
    { captured_on: "2026-12-01", total_reviews: 142 },
    { captured_on: "2026-11-01", total_reviews: 128 },
  ],
};

describe("reportHandler — access", () => {
  beforeEach(() => vi.clearAllMocks());

  it("renders a mobile HTML page that is never cached, never indexed, never leaks the referrer", async () => {
    mockReportDb(HAPPY);
    const { res, html } = await render();

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/text\/html/);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(html).toContain('<html lang="es">');
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(html).toContain('name="viewport"');
    expect(html).not.toContain("<script");
  });

  it("404s a token that does not have the expected shape without touching Postgres", async () => {
    const calls = mockReportDb(HAPPY);
    const { res, html } = await render("../etc/passwd");

    expect(res.status).toBe(404);
    expect(calls).toHaveLength(0);
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(html).not.toContain("../etc/passwd");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
  });

  it("404s an unknown or rotated token with a generic page", async () => {
    const calls = mockReportDb({ business: null });
    const { res, html } = await render();

    expect(res.status).toBe(404);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).toContain("report_token = $1");
    expect(calls[0]!.params).toEqual([TOKEN]);
    expect(html).toContain("No encontramos este informe");
    expect(html).not.toContain(TOKEN);
  });

  it("404s a switched-off business without reading its metrics", async () => {
    const calls = mockReportDb({ ...HAPPY, business: { ...BUSINESS, is_active: false } });
    const { res } = await render();

    expect(res.status).toBe(404);
    expect(calls).toHaveLength(1);
  });

  it("404s a switched-off tenant without reading its metrics", async () => {
    const calls = mockReportDb({ ...HAPPY, business: { ...BUSINESS, tenant_active: false } });
    const { res } = await render();

    expect(res.status).toBe(404);
    expect(calls).toHaveLength(1);
  });
});

describe("reportHandler — content", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the business's four aggregate figures with their comparisons", async () => {
    mockReportDb(HAPPY);
    const { html } = await render();

    expect(html).toContain("Informe mensual");
    expect(html).toContain("Café Central");

    // Toques y escaneos.
    expect(html).toContain("Toques y escaneos");
    expect(html).toContain('<p class="figure">34</p>');
    expect(html).toContain("8 más que los 30 días anteriores (26).");

    // Eligieron Google.
    expect(html).toContain("Eligieron Google");
    expect(html).toContain('<p class="figure">12</p>');
    expect(html).toContain("3 más que los 30 días anteriores (9).");

    // Reseñas nuevas en Google.
    expect(html).toContain("Reseñas nuevas en Google");
    expect(html).toContain('<p class="figure">+14</p>');
    expect(html).toContain("Entre el 1 nov 2026 y el 1 dic 2026");
    expect(html).toContain("total en tu ficha: 142");

    // Promedio de estrellas.
    expect(html).toContain("Promedio de estrellas");
    expect(html).toContain('<p class="figure">4,2</p>');
    expect(html).toContain("Según 5 calificaciones en los últimos 30 días.");
  });

  it("queries the business's own tenant schema and nothing private", async () => {
    const calls = mockReportDb(HAPPY);
    await render();

    const sqls = calls.map((c) => c.sql);
    expect(sqls.some((s) => s.includes('"tenant_a7f3"."links"'))).toBe(true);
    for (const sql of sqls) expect(sql).not.toContain("tag_feedback");

    expect(calls[0]!.params).toEqual([TOKEN]);
    // Business id + tenant id flow into every metric query.
    const taps = calls.find((c) => c.sql.includes("analytics.link_clicks"))!;
    expect(taps.params).toEqual(["tenant-uuid", "business-uuid", "30 days", "60 days"]);
    const actions = calls.find((c) => c.sql.includes("analytics.tag_ratings"))!;
    expect(actions.params).toEqual(["tenant-uuid", "business-uuid", "30 days", "60 days"]);
    const snapshots = calls.find((c) => c.sql.includes("public.business_review_counts"))!;
    expect(snapshots.params).toEqual(["business-uuid", "tenant-uuid"]);
  });

  it("never shows the average below the minimum sample, only the count", async () => {
    mockReportDb({
      ...HAPPY,
      actions: { google_recent: 0, google_previous: 0, rated_recent: 3, rating_sum_recent: 15 },
    });
    const { html } = await render();

    expect(html).toContain("3 calificaciones");
    expect(html).toContain("con menos de 5 no publicamos un promedio");
    // 15 / 3 = 5,0 would be the misleading number; it must not appear.
    expect(html).not.toContain("5,0");
  });

  it("says nobody rated yet instead of drawing a zero average", async () => {
    mockReportDb({ ...HAPPY, actions: { google_recent: 0, google_previous: 0, rated_recent: 0, rating_sum_recent: null } });
    const { html } = await render();

    expect(html).toContain("Todavía no hay calificaciones en la pantalla de reseña.");
  });

  it("with a single Google reading shows the total and says the next one will show the change", async () => {
    mockReportDb({
      ...HAPPY,
      snapshots: [{ captured_on: "2026-12-01", total_reviews: "142" }],
    });
    const { html } = await render();

    expect(html).toContain('<p class="figure">142</p>');
    expect(html).toContain("Reseñas en tu ficha de Google al 1 dic 2026.");
    expect(html).toContain("La próxima medición mostrará cuántas se sumaron.");
    expect(html).not.toContain("+14");
  });

  it("with readings too close together does not invent a monthly delta", async () => {
    mockReportDb({
      ...HAPPY,
      snapshots: [
        { captured_on: "2026-12-01", total_reviews: 142 },
        { captured_on: "2026-11-25", total_reviews: 138 },
      ],
    });
    const { html } = await render();

    expect(html).toContain("La próxima medición mostrará cuántas se sumaron.");
    expect(html).not.toContain("+4");
  });

  it("says there are no Google readings when the operator has not entered any", async () => {
    mockReportDb({ ...HAPPY, snapshots: [] });
    const { html } = await render();

    expect(html).toContain("Aún no hay mediciones de reseñas en Google.");
  });

  it("shows zero-vs-zero comparison without dividing by zero", async () => {
    mockReportDb({
      taps: { recent: 0, previous: 0 },
      actions: { google_recent: 0, google_previous: 0, rated_recent: 0, rating_sum_recent: null },
      snapshots: [],
    });
    const { html } = await render();

    expect(html).toContain("Sin movimientos en los últimos 30 días.");
    expect(html).not.toContain("%");
  });

  it("escapes the business name everywhere it appears", async () => {
    const evil = '<img src=x onerror="alert(1)">';
    mockReportDb({ ...HAPPY, business: { ...BUSINESS, name: evil } });
    const { html } = await render();

    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain(`<title>Informe mensual — ${escapeForTitle(evil)}</title>`);
  });

  it("offers no admin link, no login and no dashboard anywhere", async () => {
    mockReportDb(HAPPY);
    const { html } = await render();

    for (const forbidden of ["/dashboard", "/login", "/signup", "/api/", "href=\""]) {
      expect(html).not.toContain(forbidden);
    }
  });
});

function escapeForTitle(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
