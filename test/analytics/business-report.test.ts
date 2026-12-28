import { describe, it, expect } from "vitest";
import {
  REPORT_PREVIOUS_WINDOW,
  REPORT_WINDOW,
  SNAPSHOT_MIN_GAP_DAYS,
  buildBusinessActionsQuery,
  buildBusinessReport,
  buildBusinessReviewSnapshotsQuery,
  buildBusinessTapsQuery,
  summarizeReviewSnapshots,
  toPeriodCounts,
  toRatingsSummary,
} from "../../src/analytics/business-report";
import { MIN_RATED_SAMPLE } from "../../src/analytics/review-gate";

// ---------------------------------------------------------------------------
// The business report's numbers: taps and Google choices over the last 30 days
// vs the 30 before, in-store ratings with the MIN_RATED_SAMPLE floor, and
// "new reviews" from the operator's monthly Google Maps readings.
// ---------------------------------------------------------------------------

const TENANT_ID = "tenant-uuid";
const BUSINESS_ID = "business-uuid";
const LINKS_TABLE = '"tenant_a7f3"."links"';

describe("report query builders", () => {
  it("counts taps/scans for the business's links in both 30-day windows", () => {
    const q = buildBusinessTapsQuery(TENANT_ID, BUSINESS_ID, LINKS_TABLE);

    expect(q.text).toContain("analytics.link_clicks c");
    expect(q.text).toContain(`JOIN ${LINKS_TABLE} l ON l.id = c.link_id`);
    expect(q.text).toContain("JOIN public.locations loc ON loc.id = l.location_id");
    expect(q.text).toContain("c.tenant_id = $1");
    expect(q.text).toContain("loc.business_id = $2");
    expect(q.text).toContain("NOW() - CAST($3 AS interval)");
    expect(q.text).toContain("NOW() - CAST($4 AS interval)");
    expect(q.params).toEqual([TENANT_ID, BUSINESS_ID, REPORT_WINDOW, REPORT_PREVIOUS_WINDOW]);
    expect(REPORT_WINDOW).toBe("30 days");
    expect(REPORT_PREVIOUS_WINDOW).toBe("60 days");
  });

  it("counts Google choices and ratings from tag_ratings for the business's branches", () => {
    const q = buildBusinessActionsQuery(TENANT_ID, BUSINESS_ID);

    expect(q.text).toContain("analytics.tag_ratings r");
    expect(q.text).toContain("JOIN public.locations loc ON loc.id = r.location_id");
    expect(q.text).toContain("r.tenant_id = $1");
    expect(q.text).toContain("loc.business_id = $2");
    expect(q.text).toContain("action_taken = 'google_redirect'");
    expect(q.text).toContain("COUNT(r.rating)");
    expect(q.text).toContain("SUM(r.rating)");
    expect(q.params).toEqual([TENANT_ID, BUSINESS_ID, REPORT_WINDOW, REPORT_PREVIOUS_WINDOW]);
  });

  it("reads the business's monthly review snapshots newest first as YYYY-MM-DD", () => {
    const q = buildBusinessReviewSnapshotsQuery(TENANT_ID, BUSINESS_ID);

    expect(q.text).toContain("public.business_review_counts");
    expect(q.text).toContain("to_char(captured_on, 'YYYY-MM-DD') AS captured_on");
    expect(q.text).toContain("business_id = $1 AND tenant_id = $2");
    expect(q.text).toContain("ORDER BY captured_on DESC");
    expect(q.params).toEqual([BUSINESS_ID, TENANT_ID]);
  });
});

describe("toPeriodCounts", () => {
  it("coerces driver strings to numbers", () => {
    expect(toPeriodCounts({ recent: "34", previous: "26" })).toEqual({ recent: 34, previous: 26 });
  });

  it("keeps zeroes", () => {
    expect(toPeriodCounts({ recent: 0, previous: "0" })).toEqual({ recent: 0, previous: 0 });
  });
});

describe("toRatingsSummary", () => {
  it("publishes the average only at or above the minimum sample", () => {
    expect(
      toRatingsSummary({ rated_recent: MIN_RATED_SAMPLE, rating_sum_recent: "21" }),
    ).toEqual({ count: 5, average: 4.2 });
  });

  it("withholds the average below the floor, keeping the count", () => {
    expect(
      toRatingsSummary({ rated_recent: MIN_RATED_SAMPLE - 1, rating_sum_recent: "20" }),
    ).toEqual({ count: 4, average: null });
  });

  it("has no average when nobody rated", () => {
    expect(toRatingsSummary({ rated_recent: 0, rating_sum_recent: null })).toEqual({
      count: 0,
      average: null,
    });
  });
});

function snap(capturedOn: string, total: number) {
  return { capturedOn, total };
}

describe("summarizeReviewSnapshots", () => {
  it("returns empty fields when there are no readings", () => {
    expect(summarizeReviewSnapshots([])).toEqual({ latest: null, previous: null, added: null });
  });

  it("with a single reading reports it but no delta yet", () => {
    expect(summarizeReviewSnapshots([snap("2026-12-01", 142)])).toEqual({
      latest: snap("2026-12-01", 142),
      previous: null,
      added: null,
    });
  });

  it("subtracts the previous monthly reading from the latest", () => {
    const summary = summarizeReviewSnapshots([
      snap("2026-12-01", 142),
      snap("2026-11-01", 128),
    ]);

    expect(summary).toEqual({
      latest: snap("2026-12-01", 142),
      previous: snap("2026-11-01", 128),
      added: 14,
    });
  });

  it("ignores a reading taken less than the minimum gap before the latest", () => {
    const summary = summarizeReviewSnapshots([
      snap("2026-12-01", 142),
      snap("2026-11-25", 138),
      snap("2026-10-30", 120),
    ]);

    expect(summary.previous).toEqual(snap("2026-10-30", 120));
    expect(summary.added).toBe(22);
  });

  it("has no delta when every earlier reading is closer than the minimum gap", () => {
    expect(
      summarizeReviewSnapshots([snap("2026-12-01", 142), snap("2026-11-20", 140)]),
    ).toEqual({
      latest: snap("2026-12-01", 142),
      previous: null,
      added: null,
    });
  });

  it("accepts a reading exactly at the minimum gap", () => {
    const summary = summarizeReviewSnapshots([
      snap("2026-12-01", 142),
      snap("2026-11-11", 128),
    ]);

    expect(SNAPSHOT_MIN_GAP_DAYS).toBe(20);
    expect(summary.added).toBe(14);
  });

  it("sorts unsorted rows before choosing latest and baseline", () => {
    const summary = summarizeReviewSnapshots([
      snap("2026-10-30", 120),
      snap("2026-12-01", 142),
      snap("2026-11-01", 128),
    ]);

    expect(summary.latest).toEqual(snap("2026-12-01", 142));
    expect(summary.previous).toEqual(snap("2026-11-01", 128));
    expect(summary.added).toBe(14);
  });
});

describe("buildBusinessReport", () => {
  it("assembles the four sections, coercing driver values", () => {
    const report = buildBusinessReport({
      taps: { recent: "34", previous: "26" },
      actions: {
        google_recent: "12",
        google_previous: "9",
        rated_recent: "5",
        rating_sum_recent: "21",
      },
      snapshots: [
        { captured_on: "2026-12-01", total_reviews: "142" },
        { captured_on: "2026-11-01", total_reviews: "128" },
      ],
    });

    expect(report).toEqual({
      taps: { recent: 34, previous: 26 },
      google: { recent: 12, previous: 9 },
      ratings: { count: 5, average: 4.2 },
      reviews: {
        latest: { capturedOn: "2026-12-01", total: 142 },
        previous: { capturedOn: "2026-11-01", total: 128 },
        added: 14,
      },
    });
  });
});
