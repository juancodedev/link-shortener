import type { Handler } from "hono";
import type { AppEnv, HonoVars } from "../types/env";
import { withClient } from "../db/client";
import { ValidationError, NotFoundError } from "../middleware/error";
import { isUuid } from "../utils/validation";
import { generateReportToken } from "../utils/report-token";
import { BUSINESS_TIME_ZONE } from "../analytics/metrics";

// ---------------------------------------------------------------------------
// Business report link + monthly Google review readings
//
// `/informe/<token>` is the read-only report a café owner can open without an
// account (src/handlers/report.ts). Everything that WRITES its inputs lives
// here, behind the same `auth` + tenant middleware as the rest of the
// operator's dashboard:
//
//   POST   /api/businesses/:id/report-link     create, or rotate with rotate:true
//   DELETE /api/businesses/:id/report-link     remove (old URL stops resolving)
//   POST   /api/businesses/:id/review-counts   today's Google Maps total
//
// Every query filters on `tenant_id`. A business id is a uuid, and "a valid
// uuid" is not "yours".
// ---------------------------------------------------------------------------

interface ReportTokenRow {
  report_token: string;
}

function requireUuid(id: string): void {
  // Not a uuid cannot be one of yours; asking Postgres would fail the cast and
  // surface as a 500.
  if (!isUuid(id)) throw new NotFoundError("Business not found", "not_found");
}

// ---------------------------------------------------------------------------
// POST /api/businesses/:id/report-link
// ---------------------------------------------------------------------------

/**
 * Creates the business's report link, or rotates it when the body says
 * `{ "rotate": true }`.
 *
 * "Create" is idempotent on purpose: if the business already has a token,
 * `COALESCE` returns the existing one instead of invalidating a link the
 * operator may already have printed or sent. Rotation is the explicit,
 * destructive action, so it is never what a repeated click means.
 */
export const createBusinessReportLink: Handler<{
  Bindings: AppEnv;
  Variables: HonoVars;
}> = async (c) => {
  const tenant = c.get("tenant");
  const id = c.req.param("id")!;
  requireUuid(id);

  let body: { rotate?: unknown };
  try {
    body = await c.req.json();
  } catch {
    throw new ValidationError("Invalid JSON body", "invalid_request");
  }
  if (body?.rotate !== undefined && typeof body.rotate !== "boolean") {
    throw new ValidationError("rotate must be a boolean", "invalid_request");
  }
  const rotate = body?.rotate === true;

  const token = generateReportToken();
  const sql = rotate
    ? `UPDATE public.businesses
          SET report_token = $1
        WHERE id = $2 AND tenant_id = $3
        RETURNING report_token`
    : `UPDATE public.businesses
          SET report_token = COALESCE(report_token, $1)
        WHERE id = $2 AND tenant_id = $3
        RETURNING report_token`;

  const row = await withClient(c.env, async (client) => {
    const res = await client.query<ReportTokenRow>(sql, [token, id, tenant.tenantId]);
    return res.rows[0];
  });

  if (!row) throw new NotFoundError("Business not found", "not_found");

  return c.json({ report_token: row.report_token });
};

// ---------------------------------------------------------------------------
// DELETE /api/businesses/:id/report-link
// ---------------------------------------------------------------------------

export const deleteBusinessReportLink: Handler<{
  Bindings: AppEnv;
  Variables: HonoVars;
}> = async (c) => {
  const tenant = c.get("tenant");
  const id = c.req.param("id")!;
  requireUuid(id);

  const row = await withClient(c.env, async (client) => {
    const res = await client.query<{ id: string }>(
      `UPDATE public.businesses
          SET report_token = NULL
        WHERE id = $1 AND tenant_id = $2
        RETURNING id`,
      [id, tenant.tenantId],
    );
    return res.rows[0];
  });

  if (!row) throw new NotFoundError("Business not found", "not_found");

  return c.json({ ok: true });
};

// ---------------------------------------------------------------------------
// POST /api/businesses/:id/review-counts
// ---------------------------------------------------------------------------

/**
 * Records the total number of reviews Google Maps shows for this business.
 *
 * The operator reads it off the listing once a month; the report subtracts two
 * readings to say how many reviews are new. One reading per business and
 * Chile calendar day, so saving again the same day corrects the figure instead
 * of piling up duplicate rows.
 *
 * The business check lives in the INSERT's `SELECT ... WHERE b.id = $3 AND
 * b.tenant_id = $4`: a business that is not the tenant's produces no row and
 * the handler returns 404, without a separate ownership query.
 */
export const saveBusinessReviewCount: Handler<{
  Bindings: AppEnv;
  Variables: HonoVars;
}> = async (c) => {
  const tenant = c.get("tenant");
  const id = c.req.param("id")!;
  requireUuid(id);

  let body: { total?: unknown };
  try {
    body = await c.req.json();
  } catch {
    throw new ValidationError("Invalid JSON body", "invalid_request");
  }

  const total = body?.total;
  if (typeof total !== "number" || !Number.isInteger(total) || total < 0) {
    throw new ValidationError("total must be a non-negative integer", "invalid_request");
  }

  const row = await withClient(c.env, async (client) => {
    const res = await client.query<{ captured_on: string; total_reviews: number | string }>(
      `INSERT INTO public.business_review_counts (business_id, tenant_id, captured_on, total_reviews)
       SELECT b.id, b.tenant_id, (NOW() AT TIME ZONE $1)::date, $2
         FROM public.businesses b
        WHERE b.id = $3 AND b.tenant_id = $4
       ON CONFLICT (business_id, captured_on)
       DO UPDATE SET total_reviews = EXCLUDED.total_reviews
       RETURNING to_char(captured_on, 'YYYY-MM-DD') AS captured_on, total_reviews`,
      [BUSINESS_TIME_ZONE, total, id, tenant.tenantId],
    );
    return res.rows[0];
  });

  if (!row) throw new NotFoundError("Business not found", "not_found");

  return c.json({
    captured_on: row.captured_on,
    total_reviews: Number(row.total_reviews),
  });
};
