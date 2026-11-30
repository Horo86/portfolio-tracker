import type { PriceDay, PriceHistory } from "../api/types";
import type { Handler } from "./fetchStub";

// An invented price history (D-204, D-207) for the unit tests: the figures need not add up,
// the card shows what the server sent. Three provider closes (solid), a hole (dashed, the
// days in it stale), a manual price and its flat tail; a purchase, a sale, a dividend, a split.

export const ASSET_ID = "00000000-0000-4000-8000-0000000000b2";
export const ACCOUNT_ID = "00000000-0000-4000-8000-0000000000a1";

const day = (d: string, price: string | null, price_day: string | null,
             source: PriceDay["source"], quantity: string, value: string,
             pmc: string | null = "95.50"): PriceDay =>
  ({ day: d, price, price_day, source, pmc, quantity, value, value_partial: false }); // prettier-ignore

export const DAYS: PriceDay[] = [
  day("2026-10-01", null, null, "NONE", "20", "1910.00", null), // valued at cost
  day("2026-10-02", "100.00", "2026-10-02", "PROVIDER", "20", "2000.00"),
  day("2026-10-03", "100.00", "2026-10-02", "PROVIDER", "20", "2000.00"), // a Saturday: the last close
  day("2026-10-05", "101.25", "2026-10-05", "PROVIDER", "10", "1012.50"),
  day("2026-10-14", "101.25", "2026-10-05", "STALE", "10", "1012.50"),
  day("2026-10-15", "103.40", "2026-10-15", "PROVIDER", "10", "1034.00"),
  day("2026-10-20", "104.00", "2026-10-20", "MANUAL", "10", "1040.00"),
  day("2026-10-24", "104.00", "2026-10-20", "MANUAL", "10", "1040.00"),
]; // prettier-ignore

export const PRICE_HISTORY: PriceHistory = {
  asset_id: ASSET_ID,
  currency: "EUR",
  quote_unit: "CURRENCY",
  valuation_day: "2026-10-24",
  range: "MAX",
  range_start: null,
  step: "DAY",
  first_day: "2026-10-01",
  points: [
    { day: "2026-10-02", price: "100.00", kind: "PROVIDER" },
    { day: "2026-10-05", price: "101.25", kind: "PROVIDER" },
    { day: "2026-10-15", price: "103.40", kind: "PROVIDER" },
    { day: "2026-10-20", price: "104.00", kind: "MANUAL" },
  ],
  segments: [
    { start: "2026-10-02", end: "2026-10-05", style: "SOLID", flat: false },
    { start: "2026-10-05", end: "2026-10-15", style: "DASHED", flat: false },
    { start: "2026-10-15", end: "2026-10-20", style: "DASHED", flat: false },
    { start: "2026-10-20", end: "2026-10-24", style: "DASHED", flat: true },
  ],
  days: DAYS,
  markers: [
    { day: "2026-10-01", kind: "BUY", account_id: ACCOUNT_ID, transaction_id: "t1", price: "95.50", ratio: null },
    { day: "2026-10-05", kind: "SELL", account_id: ACCOUNT_ID, transaction_id: "t2", price: "101.00", ratio: null },
    { day: "2026-10-15", kind: "INCOME", account_id: ACCOUNT_ID, transaction_id: "t3", price: null, ratio: null },
    { day: "2026-10-20", kind: "SPLIT", account_id: ACCOUNT_ID, transaction_id: "t4", price: null,
      ratio: { new: "2", old: "1" } },
  ],
  stale: [{ start: "2026-10-14", end: "2026-10-14" }],
  pmc_unavailable: [],
  adjusted_suspect: false,
  value_currency: "EUR",
  value_unavailable: [],
  history_pending: false,
  history_unverified: 0,
}; // prettier-ignore

/** A plain series: two provider closes joined by a solid segment, nothing else. */
export const PLAIN: Partial<PriceHistory> = {
  points: PRICE_HISTORY.points.slice(0, 2),
  segments: PRICE_HISTORY.segments.slice(0, 1),
  days: DAYS.slice(1, 4),
  markers: [],
  stale: [],
};

const RANGES = ["1M", "6M", "1Y", "3Y", "5Y", "MAX"] as const;

/** The price routes of the given securities in the given views ("/portfolio",
 * "/accounts/<id>"), every range answered with `history` (its `range` set to the one asked). */
export function priceHistoryRoutes(
  assetIds: string[],
  views: string[],
  history: Partial<PriceHistory> = {},
): Record<string, Handler> {
  const routes: Record<string, Handler> = {};
  for (const assetId of assetIds) {
    for (const view of views) {
      for (const range of RANGES) {
        routes[`GET /api/v1${view}/assets/${assetId}/history?range=${range}`] = {
          body: { ...PRICE_HISTORY, ...history, asset_id: assetId, range },
        };
      }
    }
  }
  return routes;
}
