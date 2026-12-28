// ---------------------------------------------------------------------------
// The client-facing monthly report's numbers — one business ("local") across
// all of its branches, for the last 30 days compared with the 30 before.
//
// WHAT THE REPORT CAN AND CANNOT SAY
//
// The app measures what happens THROUGH the product:
//
//   - taps/scans        → analytics.link_clicks, joined to the business's
//                         links through `public.locations.business_id`
//   - Google choices    → analytics.tag_ratings rows with action_taken =
//                         'google_redirect', same join
//   - in-store ratings  → analytics.tag_ratings.rating (optional, nullable)
//
// It does NOT measure the public review count Google Maps shows, so "reseñas
// nuevas" cannot be derived from clicks or ratings. That figure comes from the
// operator's monthly manual readings (`public.business_review_counts`). The
// report says so plainly: with a single reading there is no delta yet, never a
// guessed one.
//
// The honesty floor from `review-gate.ts` applies unchanged: below
// MIN_RATED_SAMPLE rated scans, `ratings.average` is null and the report shows
// only the count. A mean over three self-selected ratings is noise with a
// decimal point, and a café owner would act on it.
//
// The previous window is not a separate "60 days" figure: it is the 30-day
// slice between 60 and 30 days ago, computed inside the same query as the
// recent one so both halves describe exactly the same underlying join.
// ---------------------------------------------------------------------------

import type { BoundQuery } from "./metrics";
import { MIN_RATED_SAMPLE } from "./review-gate";

/** The report's forward-looking window: the last 30 days. */
export const REPORT_WINDOW = "30 days";

/**
 * How far back the comparison reaches: from "now" to 60 days ago. The previous
 * period is the [60d, 30d) slice.
 */
export const REPORT_PREVIOUS_WINDOW = "60 days";

/**
 * Minimum days between the two readings used for "reseñas nuevas".
 *
 * A monthly cadence is ~30 days; 20 days keeps a reading taken a few days early
 * or late from being compared with one from last week, which would turn a
 * couple of new reviews into a fake monthly figure.
 */
export const SNAPSHOT_MIN_GAP_DAYS = 20;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Result shapes
// ---------------------------------------------------------------------------

/** A count over the last 30 days and over the 30 before. */
export interface PeriodCounts {
  recent: number;
  previous: number;
}

/** Rated scans in the last 30 days; `average` is null below the floor. */
export interface RatingsSummary {
  count: number;
  average: number | null;
}

/** One manual Google Maps reading, after coercion. */
export interface ReviewSnapshot {
  /** Chile calendar day, `YYYY-MM-DD`. */
  capturedOn: string;
  total: number;
}

/** What the report can say about new Google reviews. */
export interface ReviewDelta {
  latest: ReviewSnapshot | null;
  /** Most recent reading at least SNAPSHOT_MIN_GAP_DAYS before latest. */
  previous: ReviewSnapshot | null;
  /** latest.total - previous.total, or null when there is no baseline. */
  added: number | null;
}

/** The four aggregate sections of the client report. */
export interface BusinessReport {
  taps: PeriodCounts;
  google: PeriodCounts;
  ratings: RatingsSummary;
  reviews: ReviewDelta;
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/**
 * Taps and scans on the business's links, last 30 days vs the 30 before.
 *
 * `analytics.link_clicks.link_id` has no foreign key (links live in the
 * tenant's schema), so the join runs through the tenant's own `links` table,
 * qualified by the caller from the validated tenant schema. From a link, the
 * branch (`location_id`) leads to its business. A link with no branch is not
 * part of any business and is excluded by the inner join — correctly, since the
 * report belongs to one local.
 *
 * `c.tenant_id = $1` is the isolation boundary: a click row in a shared schema
 * must never be countable through another tenant's path.
 */
export function buildBusinessTapsQuery(
  tenantId: string,
  businessId: string,
  linksTable: string,
): BoundQuery {
  return {
    text: `SELECT
            COUNT(*) FILTER (WHERE c.created_at >= NOW() - CAST($3 AS interval))::int AS recent,
            COUNT(*) FILTER (
              WHERE c.created_at >= NOW() - CAST($4 AS interval)
                AND c.created_at < NOW() - CAST($3 AS interval)
            )::int AS previous
       FROM analytics.link_clicks c
       JOIN ${linksTable} l ON l.id = c.link_id
       JOIN public.locations loc ON loc.id = l.location_id
      WHERE c.tenant_id = $1
        AND loc.business_id = $2`,
    params: [tenantId, businessId, REPORT_WINDOW, REPORT_PREVIOUS_WINDOW],
  };
}

/**
 * Google choices and in-store ratings across the business's branches.
 *
 * `google_*` counts every scan that took the `google_redirect` branch, rated
 * or not — the same definition `review-gate.ts` uses for its derivation rate.
 * `rated_recent`/`rating_sum_recent` cover only the recent window and only rows
 * that carried a star, because the average is a recent-period sentiment figure,
 * not a comparison metric.
 *
 * `JOIN public.locations` is an inner join on purpose: a rating whose location
 * was deleted (`ON DELETE SET NULL`) has no business and cannot be attributed
 * to this local's report. Counts must be reproducible from what the report
 * describes, not inflated by orphaned rows.
 */
export function buildBusinessActionsQuery(tenantId: string, businessId: string): BoundQuery {
  return {
    text: `SELECT
            COUNT(*) FILTER (
              WHERE r.action_taken = 'google_redirect'
                AND r.scanned_at >= NOW() - CAST($3 AS interval)
            )::int AS google_recent,
            COUNT(*) FILTER (
              WHERE r.action_taken = 'google_redirect'
                AND r.scanned_at >= NOW() - CAST($4 AS interval)
                AND r.scanned_at < NOW() - CAST($3 AS interval)
            )::int AS google_previous,
            COUNT(r.rating) FILTER (
              WHERE r.scanned_at >= NOW() - CAST($3 AS interval)
            )::int AS rated_recent,
            SUM(r.rating) FILTER (
              WHERE r.scanned_at >= NOW() - CAST($3 AS interval)
            ) AS rating_sum_recent
       FROM analytics.tag_ratings r
       JOIN public.locations loc ON loc.id = r.location_id
      WHERE r.tenant_id = $1
        AND loc.business_id = $2`,
    params: [tenantId, businessId, REPORT_WINDOW, REPORT_PREVIOUS_WINDOW],
  };
}

/**
 * The business's manual review readings, newest first.
 *
 * Dates are formatted in SQL (`to_char`) so the handler receives plain
 * `YYYY-MM-DD` strings. A `DATE` read through `pg` would become a JS `Date` at
 * local midnight and can shift a day depending on the Worker's timezone; the
 * report must show the exact day the operator entered.
 */
export function buildBusinessReviewSnapshotsQuery(tenantId: string, businessId: string): BoundQuery {
  return {
    text: `SELECT to_char(captured_on, 'YYYY-MM-DD') AS captured_on,
                  total_reviews
             FROM public.business_review_counts
            WHERE business_id = $1 AND tenant_id = $2
            ORDER BY captured_on DESC`,
    params: [businessId, tenantId],
  };
}

// ---------------------------------------------------------------------------
// Coercion and summaries
// ---------------------------------------------------------------------------

/**
 * Coerces a COUNT/SUM row to numbers.
 *
 * `pg` returns bigint counts as strings, so `"34"` must become 34 before the
 * report does arithmetic (or subtraction of strings would still be right but
 * equality checks and comparisons would not).
 */
export function toPeriodCounts(row: {
  recent: number | string;
  previous: number | string;
}): PeriodCounts {
  return {
    recent: Number(row.recent),
    previous: Number(row.previous),
  };
}

/**
 * Applies the sample floor to the recent ratings.
 *
 * `average` stays null below MIN_RATED_SAMPLE, never rounded. The sum can be
 * null when nobody rated (Postgres SUM over zero rows), which is also null.
 */
export function toRatingsSummary(row: {
  rated_recent: number | string;
  rating_sum_recent: number | string | null;
}): RatingsSummary {
  const count = Number(row.rated_recent);
  const sum = row.rating_sum_recent === null ? null : Number(row.rating_sum_recent);

  if (count < MIN_RATED_SAMPLE || sum === null) {
    return { count, average: null };
  }
  return {
    count,
    average: Math.round((sum / count) * 10) / 10,
  };
}

/**
 * Chooses the latest reading and the baseline at least SNAPSHOT_MIN_GAP_DAYS
 * earlier, then subtracts.
 *
 * Rows are sorted here as well as in SQL: the function is pure and should not
 * silently depend on the caller's ordering. With only one reading, or when
 * every earlier reading is too close to serve as a monthly baseline, `previous`
 * and `added` are null — the report shows the total and says the next reading
 * will show the change rather than inventing one.
 */
export function summarizeReviewSnapshots(rows: ReviewSnapshot[]): ReviewDelta {
  if (rows.length === 0) {
    return { latest: null, previous: null, added: null };
  }

  const sorted = [...rows].sort((a, b) =>
    a.capturedOn < b.capturedOn ? 1 : a.capturedOn > b.capturedOn ? -1 : 0,
  );
  const latest = sorted[0]!;
  const latestMs = Date.parse(`${latest.capturedOn}T00:00:00Z`);

  const previous =
    sorted.slice(1).find((snapshot) => {
      const ms = Date.parse(`${snapshot.capturedOn}T00:00:00Z`);
      if (Number.isNaN(latestMs) || Number.isNaN(ms)) return false;
      return (latestMs - ms) / MS_PER_DAY >= SNAPSHOT_MIN_GAP_DAYS;
    }) ?? null;

  return {
    latest,
    previous,
    added: previous ? latest.total - previous.total : null,
  };
}

/** Assembles the report's sections from the three query results. */
export function buildBusinessReport(input: {
  taps: { recent: number | string; previous: number | string };
  actions: {
    google_recent: number | string;
    google_previous: number | string;
    rated_recent: number | string;
    rating_sum_recent: number | string | null;
  };
  snapshots: { captured_on: string; total_reviews: number | string }[];
}): BusinessReport {
  return {
    taps: toPeriodCounts(input.taps),
    google: toPeriodCounts({
      recent: input.actions.google_recent,
      previous: input.actions.google_previous,
    }),
    ratings: toRatingsSummary(input.actions),
    reviews: summarizeReviewSnapshots(
      input.snapshots.map((row) => ({
        capturedOn: row.captured_on,
        total: Number(row.total_reviews),
      })),
    ),
  };
}
