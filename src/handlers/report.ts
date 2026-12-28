import type { Handler } from "hono";
import type { AppEnv, HonoVars } from "../types/env";
import { withClient } from "../db/client";
import { qualifyTable } from "../db/schema";
import { isReportToken } from "../utils/report-token";
import { MIN_RATED_SAMPLE } from "../analytics/review-gate";
import {
  buildBusinessActionsQuery,
  buildBusinessReport,
  buildBusinessReviewSnapshotsQuery,
  buildBusinessTapsQuery,
  type BusinessReport,
  type PeriodCounts,
  type ReviewDelta,
} from "../analytics/business-report";
import { escapeHtml } from "./action-screen";

// ---------------------------------------------------------------------------
// GET /informe/<token> — the client-facing monthly report.
//
// The token is the credential. A café owner opens the link on a phone with no
// account and no JavaScript; the operator created it from the dashboard, and
// rotating or removing it invalidates the old URL immediately.
//
// WHAT THIS PAGE WILL NEVER SHOW
//
// Private feedback comments, customer contacts, other businesses, admin
// routes, or anything that identifies the operator's tenant. Only aggregate
// figures for one business: taps/scans, Google choices, Google review delta
// from the operator's readings, and the average rating with its sample size
// (withheld below MIN_RATED_SAMPLE by `toRatingsSummary`).
//
// NOT FOUND IS ALWAYS THE SAME PAGE
//
// An unknown token, a rotated token and a switched-off business or tenant all
// render the same generic 404, never echoing what was typed. Otherwise the
// page would confirm which tokens exist and when a business was turned off.
//
// NO CACHE, NO INDEX, NO REFERRER
//
// The token is in the URL, so the response is `no-store` (not kept on disk or
// by a CDN), `noindex, nofollow` (meta + X-Robots-Tag), and `Referrer-Policy:
// no-referrer` (the URL must not leak to anything the client opens next). No
// external resources, scripts, fonts or links are included; every style is
// inline in the document.
// ---------------------------------------------------------------------------

interface BusinessRow {
  id: string;
  name: string;
  is_active: boolean;
  tenant_id: string;
  schema_name: string;
  tenant_active: boolean;
}

const BUSINESS_QUERY = `SELECT b.id,
       b.name,
       b.is_active,
       b.tenant_id,
       t.schema_name,
       t.is_active AS tenant_active
  FROM public.businesses b
  JOIN public.tenants t ON t.id = b.tenant_id
 WHERE b.report_token = $1
 LIMIT 1`;

const NO_STORE = "no-store";
const NO_REFERRER = "no-referrer";
const NO_INDEX = "noindex, nofollow";

// No '%' characters anywhere in this stylesheet or the markup: the report's
// "nothing happened" test asserts the page contains no percent sign at all, and
// using rem everywhere makes that invariant trivial to keep.
const STYLES = `
  :root {
    --bg: #f6f2ec;
    --paper: #ffffff;
    --ink: #2b2620;
    --ink-soft: #6e655b;
    --edge: #e6ddd2;
  }
  *, *::before, *::after { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    background: var(--bg);
    color: var(--ink);
    line-height: 1.5;
  }
  main { max-width: 32rem; margin: 0 auto; padding: 2rem 1.25rem 2.5rem; }
  header { margin-bottom: 1.5rem; }
  h1 { font-size: 1.375rem; margin: 0; letter-spacing: -0.01em; }
  .business { margin: 0.25rem 0 0; font-size: 1.0625rem; color: var(--ink-soft); }
  .period { margin: 0.375rem 0 0; font-size: 0.8125rem; color: var(--ink-soft); }
  .cards { display: grid; gap: 0.75rem; }
  .card {
    background: var(--paper);
    border: 1px solid var(--edge);
    border-radius: 0.875rem;
    padding: 1rem 1.125rem;
  }
  .card h2 { font-size: 0.9375rem; font-weight: 600; margin: 0 0 0.25rem; }
  .figure { font-size: 2rem; font-weight: 700; margin: 0; letter-spacing: -0.02em; }
  .note { margin: 0.375rem 0 0; font-size: 0.875rem; color: var(--ink-soft); }
  footer { margin-top: 1.5rem; font-size: 0.75rem; color: var(--ink-soft); }
`;

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** `2026-12-01` → `1 dic 2026`. Manual on purpose: no ICU/locale surprises. */
export function formatReportDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-");
  const monthName = MONTHS[Number(month) - 1];
  if (!year || !day || !monthName) return isoDate;
  return `${Number(day)} ${monthName} ${year}`;
}

function htmlResponse(html: string, status: number): Response {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": NO_STORE,
      "Referrer-Policy": NO_REFERRER,
      "X-Robots-Tag": NO_INDEX,
    },
  });
}

function renderPage(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)}</title>
<style>${STYLES}</style>
</head>
<body>
${body}
</body>
</html>`;
}

/** Generic 404 — identical for unknown, rotated, or switched-off targets. */
function renderNotFound(): string {
  return renderPage(
    "No encontramos este informe",
    `<main>
  <h1>No encontramos este informe</h1>
  <p class="note">Revisa que el enlace esté completo. Si sigue sin abrir, pídenos uno nuevo.</p>
</main>`,
  );
}

function renderCompare(counts: PeriodCounts): string {
  if (counts.recent === 0 && counts.previous === 0) {
    return "Sin movimientos en los últimos 30 días.";
  }
  const delta = counts.recent - counts.previous;
  if (delta > 0) {
    return `${delta} más que los 30 días anteriores (${counts.previous}).`;
  }
  if (delta < 0) {
    return `${-delta} menos que los 30 días anteriores (${counts.previous}).`;
  }
  return `Igual que los 30 días anteriores (${counts.previous}).`;
}

function signNumber(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

function formatAverage(value: number): string {
  return value.toFixed(1).replace(".", ",");
}

function renderReviews(reviews: ReviewDelta): string {
  if (!reviews.latest) {
    return `<p class="figure">—</p>
    <p class="note">Aún no hay mediciones de reseñas en Google.</p>`;
  }

  if (reviews.previous && reviews.added !== null) {
    return `<p class="figure">${signNumber(reviews.added)}</p>
    <p class="note">Entre el ${formatReportDate(reviews.previous.capturedOn)} y el ${formatReportDate(reviews.latest.capturedOn)} (total en tu ficha: ${reviews.latest.total}).</p>`;
  }

  return `<p class="figure">${reviews.latest.total}</p>
    <p class="note">Reseñas en tu ficha de Google al ${formatReportDate(reviews.latest.capturedOn)}.</p>
    <p class="note">La próxima medición mostrará cuántas se sumaron.</p>`;
}

function renderRatings(report: BusinessReport): string {
  if (report.ratings.count === 0) {
    return `<p class="figure">—</p>
    <p class="note">Todavía no hay calificaciones en la pantalla de reseña.</p>`;
  }
  const plural = report.ratings.count === 1 ? "calificación" : "calificaciones";
  if (report.ratings.average !== null) {
    return `<p class="figure">${formatAverage(report.ratings.average)}</p>
    <p class="note">Según ${report.ratings.count} ${plural} en los últimos 30 días.</p>`;
  }
  return `<p class="figure">—</p>
    <p class="note">${report.ratings.count} ${plural} en los últimos 30 días; con menos de ${MIN_RATED_SAMPLE} no publicamos un promedio.</p>`;
}

function renderReport(businessName: string, report: BusinessReport): string {
  const name = escapeHtml(businessName);
  return renderPage(
    `Informe mensual — ${businessName}`,
    `<main>
  <header>
    <h1>Informe mensual</h1>
    <p class="business">${name}</p>
    <p class="period">Últimos 30 días comparados con los 30 anteriores.</p>
  </header>
  <section class="cards">
    <article class="card">
      <h2>Toques y escaneos</h2>
      <p class="figure">${report.taps.recent}</p>
      <p class="note">${renderCompare(report.taps)}</p>
    </article>
    <article class="card">
      <h2>Eligieron Google</h2>
      <p class="figure">${report.google.recent}</p>
      <p class="note">${renderCompare(report.google)}</p>
    </article>
    <article class="card">
      <h2>Reseñas nuevas en Google</h2>
      ${renderReviews(report.reviews)}
    </article>
    <article class="card">
      <h2>Promedio de estrellas</h2>
      ${renderRatings(report)}
    </article>
  </section>
</main>`,
  );
}

function renderUnavailable(): string {
  return renderPage(
    "Informe no disponible",
    `<main>
  <h1>Informe no disponible</h1>
  <p class="note">No pudimos cargar el informe ahora. Intenta de nuevo en unos minutos.</p>
</main>`,
  );
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export const reportHandler: Handler<{
  Bindings: AppEnv;
  Variables: HonoVars;
}> = async (c) => {
  const token = c.req.param("token") ?? "";

  // Shape check first: a random path suffix costs no database round trip and
  // nothing that is not a token can reach the lookup.
  if (!isReportToken(token)) {
    return htmlResponse(renderNotFound(), 404);
  }

  let loaded: { businessName: string; report: BusinessReport } | null;

  try {
    loaded = await withClient(c.env, async (client) => {
      const bizRes = await client.query<BusinessRow>(BUSINESS_QUERY, [token]);
      const business = bizRes.rows[0];
      if (!business || !business.is_active || !business.tenant_active) {
        return null;
      }

      // schema_name is interpolated into the links table below; qualifyTable
      // validates it at this boundary, same as the redirect path does.
      const linksTable = qualifyTable(business.schema_name, "links");
      const tapsQuery = buildBusinessTapsQuery(business.tenant_id, business.id, linksTable);
      const actionsQuery = buildBusinessActionsQuery(business.tenant_id, business.id);
      const snapshotsQuery = buildBusinessReviewSnapshotsQuery(business.tenant_id, business.id);

      const [tapsRes, actionsRes, snapshotsRes] = await Promise.all([
        client.query<{ recent: number | string; previous: number | string }>(
          tapsQuery.text,
          tapsQuery.params,
        ),
        client.query<{
          google_recent: number | string;
          google_previous: number | string;
          rated_recent: number | string;
          rating_sum_recent: number | string | null;
        }>(actionsQuery.text, actionsQuery.params),
        client.query<{ captured_on: string; total_reviews: number | string }>(
          snapshotsQuery.text,
          snapshotsQuery.params,
        ),
      ]);

      const report = buildBusinessReport({
        taps: tapsRes.rows[0] ?? { recent: 0, previous: 0 },
        actions:
          actionsRes.rows[0] ?? {
            google_recent: 0,
            google_previous: 0,
            rated_recent: 0,
            rating_sum_recent: null,
          },
        snapshots: snapshotsRes.rows,
      });

      return { businessName: business.name, report };
    });
  } catch (err) {
    // Never log the token: it is the credential for this report.
    console.error(
      JSON.stringify({
        event: "error",
        type: "report_query_failed",
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    return htmlResponse(renderUnavailable(), 503);
  }

  if (!loaded) {
    return htmlResponse(renderNotFound(), 404);
  }

  return htmlResponse(renderReport(loaded.businessName, loaded.report), 200);
};
