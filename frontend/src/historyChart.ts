// The dashboard's history card (D-206), built without ECharts so it can be tested alone: the
// range choice, the notes the route's fields call for, and the chart's option. Every figure the
// card writes is the server's decimal string through the app's formatters; the amounts become
// numbers here only for the geometry of the lines and the round ticks of the axis.

import type { DateRange, HistoryRange, ValueHistory, ValuePoint } from "./api/types";
import type { ChartTheme } from "./chartOptions";
import { formatMonth } from "./format/date";
import { readPreference, writePreference } from "./storage";

export const RANGES: readonly HistoryRange[] = ["1M", "6M", "1Y", "3Y", "5Y", "MAX"];
export const DEFAULT_RANGE: HistoryRange = "1Y";
export const RANGE_KEY = "pt.historyRange";

/** The range last chosen in this browser (one for every view), else 1Y. */
export function readRange(): HistoryRange {
  const stored = readPreference(RANGE_KEY);
  return RANGES.find((range) => range === stored) ?? DEFAULT_RANGE;
}

export function writeRange(range: HistoryRange): void {
  writePreference(RANGE_KEY, range);
}

// --- the notes -------------------------------------------------------------------------------

const STALE_LINES = 3; // past three ranges: the first two and how many more

export type HistoryNote =
  | { kind: "pending" }
  | { kind: "unverified"; count: number }
  | { kind: "fxStart"; day: string; currency: string }
  | { kind: "unavailable"; currencies: string[] }
  | { kind: "onePoint" }
  | { kind: "stale"; range: DateRange }
  | { kind: "staleMore"; count: number }
  | { kind: "estimated"; count: number };

/** The notes of a history, each from its own field of the route, in the order shown. Zero
 * points is not one point: with none there is nothing to draw and no "one more day" note. */
export function historyNotes(history: ValueHistory): HistoryNote[] {
  const notes: HistoryNote[] = [];
  if (history.history_pending) notes.push({ kind: "pending" });
  if (history.history_unverified > 0) {
    notes.push({ kind: "unverified", count: history.history_unverified });
  }
  if (history.start_currency && history.first_day) {
    notes.push({ kind: "fxStart", day: history.first_day, currency: history.start_currency });
  }
  if (history.unavailable_currencies.length > 0) {
    notes.push({ kind: "unavailable", currencies: history.unavailable_currencies });
  }
  if (history.points.length === 1) notes.push({ kind: "onePoint" });
  notes.push(...staleNotes(history.stale));
  if (history.estimated.length > 0) {
    notes.push({ kind: "estimated", count: history.estimated.length });
  }
  return notes;
}

/** The stale ranges as notes: up to three, else the first two and how many more (the price
 * chart says them the same way, D-207). */
export function staleNotes(stale: DateRange[]): HistoryNote[] {
  const notes: HistoryNote[] = [];
  const shown = stale.length > STALE_LINES ? STALE_LINES - 1 : stale.length;
  for (const range of stale.slice(0, shown)) notes.push({ kind: "stale", range });
  if (stale.length > shown) notes.push({ kind: "staleMore", count: stale.length - shown });
  return notes;
}

// --- the chart -------------------------------------------------------------------------------

/** Where the value axis starts. Mockup 01 starts at zero (maintainer, 28 November 2026); a
 * series that moves little then looks flat, to be judged on the review screenshots. The one
 * place to change it: `"dataMin"` would start at the lowest value drawn. */
export const VALUE_AXIS_MIN: 0 | "dataMin" = 0;

/** How many day labels fit under the chart: 3 on the narrowest phones, 7 on a wide card. */
export function labelCount(width: number): number {
  if (width > 0 && width <= 360) return 3;
  if (width > 0 && width <= 768) return 5;
  return 7;
}

/** The indices of the labelled days: the first, the last and evenly spaced ones between. */
export function labelIndices(length: number, count: number): number[] {
  if (length <= count) return Array.from({ length }, (_, i) => i);
  return Array.from({ length: count }, (_, k) => Math.round((k * (length - 1)) / (count - 1)));
}

export const SHORT_SPAN_DAYS = 62; // up to about two months a label names the day, beyond the month

export const dayOf = (day: string) => {
  const [year, month, date] = day.split("-").map(Number);
  return Date.UTC(year, month - 1, date);
};

/** A day's label on the axis: "28 nov" over a short span, "nov 2026" over a longer one. */
export function axisLabel(day: string, short: boolean, locale: string): string {
  if (!short) return formatMonth(day.slice(0, 7), locale);
  const format = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  return format.format(new Date(dayOf(day)));
}

/** Securities against invested capital (Q4): two solid lines (Q1), the second thinner, both
 * in the theme's chart colours; the axis pointer feeds the card's readout, no tooltip (D-163),
 * no zoom; the lines are silent and never take the focus (the table says it). */
export function valueChart(
  points: ValuePoint[],
  theme: ChartTheme,
  animation: boolean,
  width: number,
  locale: string,
) {
  const days = points.map((p) => p.day);
  const short = days.length > 0 && dayOf(days[days.length - 1]) - dayOf(days[0]) <= SHORT_SPAN_DAYS * 86_400_000;
  const labelled = new Set(labelIndices(days.length, labelCount(width)));
  const compact = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });
  const [securities, invested] = [theme.colors[0], theme.colors[1]];
  return {
    animation,
    aria: { enabled: false }, // hidden from readers; the lines differ by their width
    grid: { left: 4, right: 12, top: 12, bottom: 4, containLabel: true },
    axisPointer: { triggerOn: "mousemove|click", triggerTooltip: false },
    xAxis: {
      type: "category" as const,
      boundaryGap: false,
      data: days,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: theme.muted } },
      axisLabel: {
        color: theme.muted,
        interval: (index: number) => labelled.has(index),
        formatter: (day: string) => axisLabel(day, short, locale),
        alignMinLabel: "left" as const,
        alignMaxLabel: "right" as const,
      },
      axisPointer: {
        show: true,
        snap: true,
        type: "line" as const,
        label: { show: false },
        lineStyle: { color: theme.muted, width: 1 },
      },
    },
    yAxis: {
      type: "value" as const,
      min: VALUE_AXIS_MIN,
      splitNumber: 3,
      axisLabel: { color: theme.muted, formatter: (value: number) => compact.format(value) },
      splitLine: { lineStyle: { color: theme.muted, opacity: 0.25 } },
    },
    series: [
      {
        type: "line" as const,
        silent: true,
        showSymbol: false,
        symbol: "none",
        data: points.map((p) => Number(p.securities)),
        lineStyle: { color: securities, width: 2.5, type: "solid" as const },
        itemStyle: { color: securities },
        areaStyle: { color: securities, opacity: 0.12 },
      },
      {
        type: "line" as const,
        silent: true,
        showSymbol: false,
        symbol: "none",
        data: points.map((p) => Number(p.valued_cost)),
        lineStyle: { color: invested, width: 1.5, type: "solid" as const },
        itemStyle: { color: invested },
      },
    ],
  };
}
