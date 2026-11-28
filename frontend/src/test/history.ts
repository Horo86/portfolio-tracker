import type { ValueHistory, ValuePoint } from "../api/types";
import type { Handler } from "./fetchStub";

// An invented value history (D-204) for the unit tests: figures need not add up, the card
// shows what the server computed.

export const POINT: ValuePoint = {
  day: "2026-10-24",
  securities: "30214.40",
  invested_capital: "25640.00",
  valued_cost: "25640.00",
  unrealized: "4574.40",
  cash: "1268.20",
  total: "31482.60",
  partial: false,
  stale: false,
};

export const HISTORY: ValueHistory = {
  currency: "EUR",
  valuation_day: "2026-10-24",
  range: "1Y",
  range_start: "2025-10-24",
  step: "DAY",
  first_day: "2026-10-22",
  start_currency: null,
  points: [
    { ...POINT, day: "2026-10-22", securities: "29000.00", invested_capital: "25000.00",
      valued_cost: "25000.00", unrealized: "4000.00" },
    { ...POINT, day: "2026-10-23", securities: "29500.50", invested_capital: "25640.00",
      unrealized: "3860.50" },
    POINT,
  ],
  stale: [],
  partial: false,
  unavailable_currencies: [],
  estimated: [],
  history_pending: false,
  history_unverified: 0,
}; // prettier-ignore

const RANGES = ["1M", "6M", "1Y", "3Y", "5Y", "MAX"] as const;

/** The history routes of the views given ("/portfolio", "/accounts/<id>"), every range
 * answered with `history` (its `range` set to the one asked). */
export function historyRoutes(
  views: string[],
  history: Partial<ValueHistory> = {},
): Record<string, Handler> {
  const routes: Record<string, Handler> = {};
  for (const view of views) {
    for (const range of RANGES) {
      routes[`GET /api/v1${view}/history?range=${range}`] = {
        body: { ...HISTORY, ...history, range },
      };
    }
  }
  return routes;
}
