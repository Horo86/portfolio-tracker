// The price chart of a security's page (D-207), built without ECharts so it can be tested
// alone: the range choice, the notes the route's fields call for, and the chart's option. The
// line is the server's segments as sent, the readout and the table the server's figures: the
// browser classifies nothing and computes no amount (D-153); the decimal strings become
// numbers here only for the geometry of the lines.

import type { DateRange, PriceDay, PriceHistory, PriceMarker, PricePoint, PriceRange } from "./api/types";
import type { ChartTheme } from "./chartOptions";
import {
  axisLabel,
  dayOf,
  type HistoryNote,
  labelCount,
  labelIndices,
  RANGES,
  SHORT_SPAN_DAYS,
  staleNotes,
  VALUE_AXIS_MIN,
} from "./historyChart";
import { readPreference, writePreference } from "./storage";

// The dashboard's six ranges, the same array, so the two lists cannot drift apart (D-209).
export const PRICE_RANGES: readonly PriceRange[] = RANGES;
export const DEFAULT_PRICE_RANGE: PriceRange = "MAX"; // "Tutto": since the first transaction
export const PRICE_RANGE_KEY = "pt.priceRange";

/** The price chart's range last chosen in this browser (one for every security and view,
 * apart from the dashboard's), else since the first transaction. A value stored by 1.2.0-rc.1
 * ("6M", "1Y" or "MAX") is still one of the six. */
export function readPriceRange(): PriceRange {
  const stored = readPreference(PRICE_RANGE_KEY);
  return PRICE_RANGES.find((range) => range === stored) ?? DEFAULT_PRICE_RANGE;
}

export function writePriceRange(range: PriceRange): void {
  writePreference(PRICE_RANGE_KEY, range);
}

// --- what a sample day used -------------------------------------------------------------------

/** How the readout and the table say a day's price: a close of that day, the last close of a
 * few days before (a weekend, a holiday: not stale), a stale close, a manual price of that day
 * or of an earlier one, or none (valued at cost). Only the stale and the earlier manual price
 * are inside a dashed stretch: only they say "no data on this day". */
export type DaySource = "close" | "lastClose" | "stale" | "manual" | "manualEarlier" | "none";

export function daySource(day: PriceDay): DaySource {
  const same = day.price_day === day.day;
  switch (day.source) {
    case "PROVIDER":
      return same ? "close" : "lastClose";
    case "STALE":
      return "stale";
    case "MANUAL":
      return same ? "manual" : "manualEarlier";
    case "NONE":
      return "none";
  }
}

// --- the notes -------------------------------------------------------------------------------

export type PriceNote =
  | Extract<HistoryNote, { kind: "pending" | "unverified" | "onePoint" | "stale" | "staleMore" }>
  | { kind: "suspect" }
  | { kind: "pmcUnavailable"; currencies: string[] }
  | { kind: "valueUnavailable"; currencies: string[] }
  | { kind: "noPrice" };

/** The notes of a price history, each from its own field of the route, in the order shown. */
export function priceNotes(history: PriceHistory): PriceNote[] {
  const notes: PriceNote[] = [];
  if (history.history_pending) notes.push({ kind: "pending" });
  if (history.history_unverified > 0) {
    notes.push({ kind: "unverified", count: history.history_unverified });
  }
  if (history.adjusted_suspect) notes.push({ kind: "suspect" });
  if (history.pmc_unavailable.length > 0) {
    notes.push({ kind: "pmcUnavailable", currencies: history.pmc_unavailable });
  }
  if (history.value_unavailable.length > 0) {
    notes.push({ kind: "valueUnavailable", currencies: history.value_unavailable });
  }
  if (history.points.length === 0 && history.days.length > 0) notes.push({ kind: "noPrice" });
  if (history.days.length === 1) notes.push({ kind: "onePoint" });
  notes.push(...(staleNotes(history.stale as DateRange[]) as PriceNote[]));
  return notes;
}

// --- the chart -------------------------------------------------------------------------------

/** Whether the price axis fits the data instead of starting at zero (maintainer, 29 November
 * 2026): a price is not a sum; what matters is the price against the average cost and the
 * prices paid. The bounds take in every series on the axis (the line, the average cost and
 * the purchases and sales), so a price paid far from today's is never cut off. */
export const PRICE_AXIS_SCALE = true;

/** The shape of each kind of trade: it differs by shape, not only by colour. */
export const MARKER_SHAPES = {
  BUY: { symbol: "triangle", rotate: 0, slot: 2 },
  SELL: { symbol: "triangle", rotate: 180, slot: 2 },
  INCOME: { symbol: "circle", rotate: 0, slot: 3 },
  SPLIT: { symbol: "diamond", rotate: 0, slot: 3 },
} as const;

const MARKER_KINDS = ["BUY", "SELL", "INCOME", "SPLIT"] as const;
const DASH = [6, 4]; // the dashed stretches differ by their dash, not only by colour
const VALUE = 1; // the value of the position, on the right (D-209)
const BOTTOM = 2; // the hidden axis of the sample days and of the trades without a price

/** The value of the position (D-209): a line alone, no area, so the bottom row of trades (● and
 * ◆ in `--chart-4`) sits on the plain surface as before; in `--chart-3`, 2 px against the
 * price's 2.5 px, on its own axis from zero on the right, named with its currency in the
 * legend. Judged on the review shots, the dark theme and a phone included. */
export const VALUE_STYLE = { slot: 2, width: 2, area: false } as const;
// The bottom row of trades: a little larger and lifted clear of the axis line (its centre
// this many pixels above the baseline), so the ◆ and the ● read on every theme.
export const BOTTOM_SIZE = 14;
export const BOTTOM_LIFT = 14;

const isoOf = (time: number) => new Date(time).toISOString().slice(0, 10);

/** The sample day nearest to `time` (the axis pointer's value on the time axis), by index. */
export function nearestDay(days: readonly { day: string }[], time: number): number | null {
  if (days.length === 0 || !Number.isFinite(time)) return null;
  let low = 0;
  let high = days.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (dayOf(days[mid].day) < time) low = mid + 1;
    else high = mid;
  }
  if (low > 0 && time - dayOf(days[low - 1].day) <= dayOf(days[low].day) - time) return low - 1;
  return low;
}

type Pair = [number, number | null];

/** The price line as two series, solid and dashed, from the route's segments as sent: each
 * segment its two ends, consecutive segments of one style sharing their boundary point, a
 * change of style a break; a flat tail keeps its start's price up to its end. */
export function lineData(history: Pick<PriceHistory, "points" | "segments">) {
  const priceOf = new Map(history.points.map((p) => [p.day, Number(p.price)]));
  const runs: Record<"SOLID" | "DASHED", Pair[]> = { SOLID: [], DASHED: [] };
  let last: { style: "SOLID" | "DASHED"; end: string } | null = null;
  for (const segment of history.segments) {
    const start = priceOf.get(segment.start);
    if (start === undefined) continue;
    const end = segment.flat ? start : priceOf.get(segment.end);
    if (end === undefined) continue;
    const run = runs[segment.style];
    const joined = last?.style === segment.style && last.end === segment.start;
    if (!joined) {
      if (run.length > 0) run.push([dayOf(segment.start), null]); // a break
      run.push([dayOf(segment.start), start]);
    }
    run.push([dayOf(segment.end), end]);
    last = { style: segment.style, end: segment.end };
  }
  return runs;
}

/** The value of the position as two series, solid and dashed, one stretch per pair of
 * consecutive sample days that both have a value: dashed when either day's price, as the
 * server names its source, is not a provider close (stale, manual, none), so the value dashes
 * where the price line does; a day without a value (not held yet, no rate) is a gap. */
export function valueData(days: readonly PriceDay[]) {
  const runs: Record<"SOLID" | "DASHED", Pair[]> = { SOLID: [], DASHED: [] };
  let last: "SOLID" | "DASHED" | null = null;
  for (let i = 1; i < days.length; i++) {
    const [a, b] = [days[i - 1], days[i]];
    if (a.value === null || b.value === null) {
      last = null;
      continue;
    }
    const style = a.source === "PROVIDER" && b.source === "PROVIDER" ? "SOLID" : "DASHED";
    const run = runs[style];
    if (last !== style) {
      if (run.length > 0) run.push([dayOf(a.day), null]); // a break
      run.push([dayOf(a.day), Number(a.value)]);
    }
    run.push([dayOf(b.day), Number(b.value)]);
    last = style;
  }
  return runs;
}

/** The lowest and the highest real price in the range (the first day each was reached), for
 * the text alternative: chosen among the server's prices, none computed; null with fewer than
 * two distinct prices. A price from before the range does not count. */
export function priceExtremes(
  history: Pick<PriceHistory, "points" | "days">,
): { low: PricePoint; high: PricePoint } | null {
  const from = history.days[0]?.day;
  const inRange = from === undefined ? [] : history.points.filter((p) => p.day >= from);
  if (inRange.length < 2) return null;
  let [low, high] = [inRange[0], inRange[0]];
  for (const point of inRange) {
    if (Number(point.price) < Number(low.price)) low = point;
    if (Number(point.price) > Number(high.price)) high = point;
  }
  return low.price === high.price ? null : { low, high };
}

/** Where a trade's symbol sits: at its price in today's units on the price axis, or, with no
 * price of its own (income, a split, a trade in another currency), in a row along the bottom
 * of the plot: the browser places it at no price it would have to invent. */
const priced = (marker: PriceMarker) => marker.price !== null;

/** The price over the range (D-207): the server's solid and dashed straight segments in the
 * first chart colour, the average cost as a thin solid step line in the second (Q1), the
 * trades as symbols; the axis pointer feeds the card's readout, no tooltip (D-163), no zoom;
 * every series silent, the chart hidden from readers (the tables say it). */
export function priceChart(
  history: PriceHistory,
  theme: ChartTheme,
  animation: boolean,
  width: number,
  locale: string,
) {
  const { days, points, markers } = history;
  const times = days.map((d) => dayOf(d.day));
  const lastTime = times[times.length - 1] ?? 0;
  // The axis starts at the earlier of the first sample day and the first trade: on a WEEK or
  // MONTH series the first purchase comes before the first Sunday or month end, and a trade
  // sits on its own day, never moved to the edge (D-207 (5)); the lines then start later.
  const first = Math.min(times[0] ?? 0, ...markers.map((m) => dayOf(m.day)));
  const short = lastTime - first <= SHORT_SPAN_DAYS * 86_400_000;
  const labelled = labelIndices(days.length, labelCount(width)).map((i) =>
    i === 0 ? first : times[i],
  );
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const compact = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });
  const [price, pmc, worth] = [theme.colors[0], theme.colors[1], theme.colors[VALUE_STYLE.slot]];
  const runs = lineData(history);
  const line = (data: Pair[], dashed: boolean) => ({
    type: "line" as const,
    silent: true,
    showSymbol: false,
    symbol: "none",
    data,
    lineStyle: { color: price, width: 2.5, type: dashed ? DASH : ("solid" as const) },
    itemStyle: { color: price },
  });
  const values = valueData(days);
  const valueLine = (data: Pair[], dashed: boolean) => ({
    type: "line" as const,
    silent: true,
    yAxisIndex: VALUE,
    showSymbol: false,
    symbol: "none",
    data,
    lineStyle: { color: worth, width: VALUE_STYLE.width, type: dashed ? DASH : ("solid" as const) },
    itemStyle: { color: worth },
  });
  // Drawn first, behind the price, the average cost and the trades.
  const series: object[] = [
    valueLine(values.SOLID, false),
    valueLine(values.DASHED, true),
    line(runs.SOLID, false),
    line(runs.DASHED, true),
  ];
  if (history.segments.length === 0 && points.length === 1) {
    // A lone price with no segment to draw: a dot, so it is seen.
    series.push({
      ...line([[dayOf(points[0].day), Number(points[0].price)]], false),
      showSymbol: true,
      symbol: "circle",
      symbolSize: 6,
    });
  }
  if (history.pmc_unavailable.length === 0) {
    series.push({
      type: "line" as const,
      silent: true,
      showSymbol: false,
      symbol: "none",
      step: "end" as const,
      data: days.map((d, i): Pair => [times[i], d.pmc === null ? null : Number(d.pmc)]),
      lineStyle: { color: pmc, width: 1.5, type: "solid" as const },
      itemStyle: { color: pmc },
    });
  }
  for (const kind of MARKER_KINDS) {
    const shape = MARKER_SHAPES[kind];
    const color = theme.colors[shape.slot];
    const own = markers.filter((m) => m.kind === kind);
    const symbols = (onAxis: boolean, data: Pair[]) => ({
      type: "line" as const,
      silent: true,
      yAxisIndex: onAxis ? 0 : BOTTOM,
      data,
      symbol: shape.symbol,
      symbolRotate: shape.rotate,
      symbolSize: onAxis ? 12 : BOTTOM_SIZE,
      showSymbol: true,
      showAllSymbol: true,
      clip: false,
      ...(onAxis ? {} : { symbolOffset: [0, -BOTTOM_LIFT] }),
      lineStyle: { color, width: 0, opacity: 0 },
      itemStyle: { color, borderColor: theme.surface, borderWidth: 1.5, opacity: 1 },
    });
    const withPrice = own.filter(priced).map((m): Pair => [dayOf(m.day), Number(m.price)]);
    const without = own.filter((m) => !priced(m)).map((m): Pair => [dayOf(m.day), 0]);
    if (withPrice.length > 0) series.push(symbols(true, withPrice));
    if (without.length > 0) series.push(symbols(false, without));
  }
  // Every sample day, unseen on the hidden axis: the axis pointer snaps to each of them.
  series.push({
    type: "line" as const,
    silent: true,
    yAxisIndex: BOTTOM,
    showSymbol: false,
    symbol: "none",
    data: times.map((t): Pair => [t, 0]),
    // Unseen, but in the theme's colours like every part (never the library's own palette).
    lineStyle: { color: theme.muted, width: 0, opacity: 0 },
    itemStyle: { color: theme.muted, opacity: 0 },
  });

  return {
    animation,
    aria: { enabled: false }, // hidden from readers; dash and shape tell the parts apart
    grid: { left: 4, right: 12, top: 12, bottom: 4, containLabel: true },
    axisPointer: { triggerOn: "mousemove|click", triggerTooltip: false },
    xAxis: {
      type: "time" as const,
      min: first,
      max: lastTime,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: theme.muted } },
      splitLine: { show: false },
      axisLabel: {
        color: theme.muted,
        customValues: labelled,
        formatter: (time: number) => axisLabel(isoOf(time), short, locale),
        alignMinLabel: "left" as const,
        alignMaxLabel: "right" as const,
        hideOverlap: true,
      },
      axisPointer: {
        show: true,
        snap: true,
        type: "line" as const,
        label: { show: false },
        lineStyle: { color: theme.muted, width: 1 },
      },
    },
    yAxis: [
      {
        type: "value" as const,
        scale: PRICE_AXIS_SCALE,
        boundaryGap: ["8%", "8%"], // a little room, so no line sits on the axis's edge
        splitNumber: 3,
        axisLabel: { color: theme.muted, formatter: (value: number) => number.format(value) },
        splitLine: { lineStyle: { color: theme.muted, opacity: 0.25 } },
      },
      {
        // The value of the position: a sum, so from zero (as the dashboard's, D-206), on the
        // right; no split lines of its own, so the plot keeps one grid, the price's.
        type: "value" as const,
        position: "right" as const,
        min: VALUE_AXIS_MIN,
        splitNumber: 3,
        axisLabel: { color: theme.muted, formatter: (value: number) => compact.format(value) },
        splitLine: { show: false },
      },
      { type: "value" as const, min: 0, max: 1, show: false },
    ],
    series,
  };
}
