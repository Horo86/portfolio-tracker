import { describe, expect, it } from "vitest";

import type { PriceHistory } from "./api/types";
import { dayOf, RANGES, VALUE_AXIS_MIN } from "./historyChart";
import {
  BOTTOM_LIFT,
  BOTTOM_SIZE,
  DEFAULT_PRICE_RANGE,
  daySource,
  lineData,
  MARKER_SHAPES,
  nearestDay,
  PRICE_AXIS_SCALE,
  PRICE_RANGE_KEY,
  PRICE_RANGES,
  priceChart,
  priceExtremes,
  priceNotes,
  readPriceRange,
  VALUE_STYLE,
  valueData,
  writePriceRange,
} from "./priceChart";
import { DAYS, PRICE_HISTORY } from "./test/priceHistory";

const THEME = { colors: ["#000001", "#000002", "#000003", "#000004"], surface: "#fff", muted: "#555" };

const keysOf = (node: unknown): string[] =>
  node === null || typeof node !== "object"
    ? []
    : Object.entries(node).flatMap(([key, value]) => [key, ...keysOf(value)]);

type Series = {
  data: [number, number | null][];
  lineStyle?: { color?: string; width?: number; type?: unknown; opacity?: number };
  itemStyle?: { color?: string; borderColor?: string };
  symbol?: string;
  symbolRotate?: number;
  yAxisIndex?: number;
  step?: string;
  silent?: boolean;
  areaStyle?: unknown;
};

const t = (day: string) => dayOf(day);
const build = (history: Partial<PriceHistory> = {}, width = 800) =>
  priceChart({ ...PRICE_HISTORY, ...history }, THEME, true, width, "it");
const seriesOf = (option: ReturnType<typeof build>) => option.series as Series[];

describe("the price chart's line (D-207)", () => {
  it("draws the segments as sent: solid and dashed series sharing their boundary points", () => {
    const { SOLID, DASHED } = lineData(PRICE_HISTORY);
    expect(SOLID).toEqual([
      [t("2026-10-02"), 100],
      [t("2026-10-05"), 101.25],
    ]);
    // The dashed run starts where the solid one ends (shared point), goes on without a break,
    // and its flat tail keeps the last price up to the valuation day.
    expect(DASHED).toEqual([
      [t("2026-10-05"), 101.25],
      [t("2026-10-15"), 103.4],
      [t("2026-10-20"), 104],
      [t("2026-10-24"), 104],
    ]);
  });

  it("breaks a run that does not join, and draws a flat tail only when the server sends it", () => {
    const history = {
      points: [
        { day: "2026-10-02", price: "10", kind: "PROVIDER" as const },
        { day: "2026-10-05", price: "11", kind: "PROVIDER" as const },
        { day: "2026-10-20", price: "13", kind: "PROVIDER" as const },
        { day: "2026-10-21", price: "14", kind: "PROVIDER" as const },
      ],
      segments: [
        { start: "2026-10-02", end: "2026-10-05", style: "SOLID" as const, flat: false },
        { start: "2026-10-05", end: "2026-10-20", style: "DASHED" as const, flat: false },
        { start: "2026-10-20", end: "2026-10-21", style: "SOLID" as const, flat: false },
      ],
    };
    const { SOLID, DASHED } = lineData(history);
    expect(SOLID).toEqual([
      [t("2026-10-02"), 10],
      [t("2026-10-05"), 11],
      [t("2026-10-20"), null], // a break, not a line across the dashed stretch
      [t("2026-10-20"), 13],
      [t("2026-10-21"), 14],
    ]);
    expect(DASHED).toEqual([
      [t("2026-10-05"), 11],
      [t("2026-10-20"), 13],
    ]); // a fresh last close: no tail
  });

  it("draws the price in the first chart colour, dashed by its dash pattern, with no area", () => {
    const [solid, dashed] = seriesOf(build()).filter((s) => s.lineStyle?.color === "#000001");
    expect([solid.lineStyle?.color, dashed.lineStyle?.color]).toEqual(["#000001", "#000001"]);
    expect(solid.lineStyle?.type).toBe("solid");
    expect(dashed.lineStyle?.type).toEqual([6, 4]);
    expect([solid.lineStyle?.width, dashed.lineStyle?.width]).toEqual([2.5, 2.5]);
    expect(seriesOf(build()).some((s) => s.areaStyle)).toBe(false);
  });

  it("shows a lone price with no segment as a dot", () => {
    const lone = build({ points: [PRICE_HISTORY.points[0]], segments: [] });
    expect(seriesOf(lone).filter((s) => s.symbol === "circle" && s.yAxisIndex === undefined)).toHaveLength(1);
  });
});

describe("the average cost and the trades", () => {
  it("draws the average cost as a thin solid step line in the second colour", () => {
    const pmc = seriesOf(build()).find((s) => s.step) as Series;
    expect(pmc.step).toBe("end");
    expect(pmc.lineStyle).toMatchObject({ color: "#000002", width: 1.5, type: "solid" });
    expect(pmc.data[0]).toEqual([t("2026-10-01"), null]); // nothing held yet: no line
    expect(pmc.data[1]).toEqual([t("2026-10-02"), 95.5]);
  });

  it("leaves the average cost out when an account in view is in another currency", () => {
    const option = build({ pmc_unavailable: ["USD"] });
    expect(seriesOf(option).some((s) => s.step)).toBe(false);
  });

  it("tells the trades apart by shape: ▲ purchase, ▼ sale, ● income, ◆ split", () => {
    expect(MARKER_SHAPES.BUY).toMatchObject({ symbol: "triangle", rotate: 0 });
    expect(MARKER_SHAPES.SELL).toMatchObject({ symbol: "triangle", rotate: 180 });
    expect(MARKER_SHAPES.INCOME.symbol).toBe("circle");
    expect(MARKER_SHAPES.SPLIT.symbol).toBe("diamond");
    const symbols = seriesOf(build()).filter((s) => s.symbol && s.symbol !== "none" && s.data.length > 0);
    const shape = (s: Series) => `${s.symbol}/${s.symbolRotate ?? 0}`;
    expect(symbols.map(shape)).toEqual(["triangle/0", "triangle/180", "circle/0", "diamond/0"]);
  });

  it("puts a purchase or a sale at its price on the price axis, the others in the bottom row", () => {
    const symbols = seriesOf(build()).filter((s) => ["triangle", "circle", "diamond"].includes(s.symbol ?? ""));
    const [buy, sell, income, split] = symbols;
    expect(buy.data).toEqual([[t("2026-10-01"), 95.5]]);
    expect([buy.yAxisIndex, sell.yAxisIndex]).toEqual([0, 0]);
    expect(sell.data).toEqual([[t("2026-10-05"), 101]]);
    expect([income.yAxisIndex, split.yAxisIndex]).toEqual([2, 2]);
    // A purchase in an account of another currency has no price: the bottom row too.
    const noPrice = build({ markers: [{ ...PRICE_HISTORY.markers[0], price: null }] });
    const row = seriesOf(noPrice).find((s) => s.symbol === "triangle") as Series;
    expect(row.yAxisIndex).toBe(2);
  });
});

describe("the value of the position (D-209)", () => {
  const valueSeries = (history: Partial<PriceHistory> = {}) =>
    seriesOf(build(history)).filter((s) => s.yAxisIndex === 1);

  it("is a line alone in the third chart colour, thinner than the price, dashed by the same dash", () => {
    const [solid, dashed] = valueSeries();
    expect(VALUE_STYLE).toEqual({ slot: 2, width: 2, area: false });
    expect([solid.lineStyle?.color, dashed.lineStyle?.color]).toEqual(["#000003", "#000003"]);
    expect([solid.lineStyle?.width, dashed.lineStyle?.width]).toEqual([2, 2]);
    expect(solid.lineStyle?.type).toBe("solid");
    expect(dashed.lineStyle?.type).toEqual([6, 4]);
    // No area: the bottom row of ● and ◆ (the fourth colour) stays on the plain surface.
    expect(valueSeries().some((s) => s.areaStyle)).toBe(false);
    const all = seriesOf(build());
    expect(all.findIndex((s) => s.yAxisIndex === 1)).toBe(0); // drawn first, behind the price
  });

  it("is solid between two provider closes and dashed where a day's price is not one", () => {
    const { SOLID, DASHED } = valueData(DAYS);
    expect(SOLID).toEqual([
      [t("2026-10-02"), 2000],
      [t("2026-10-03"), 2000], // a Saturday with the last close: a provider close, solid
      [t("2026-10-05"), 1012.5],
    ]);
    expect(DASHED).toEqual([
      [t("2026-10-01"), 1910], // valued at cost: no price on that day
      [t("2026-10-02"), 2000],
      [t("2026-10-05"), null], // a break, not a line across the solid stretch
      [t("2026-10-05"), 1012.5],
      [t("2026-10-14"), 1012.5], // stale
      [t("2026-10-15"), 1034],
      [t("2026-10-20"), 1040], // manual, then its earlier manual price
      [t("2026-10-24"), 1040],
    ]);
  });

  it("leaves a gap where a day has no value: not held yet, or no rate", () => {
    const days = DAYS.map((d, i) => (i < 3 ? { ...d, quantity: null, value: null } : d));
    const { SOLID, DASHED } = valueData(days);
    expect([...SOLID, ...DASHED].every(([time]) => time >= t("2026-10-05"))).toBe(true);
    expect(valueData([DAYS[1]])).toEqual({ SOLID: [], DASHED: [] });
  });

  it("names the currencies without a rate in a note", () => {
    expect(priceNotes({ ...PRICE_HISTORY, stale: [], value_unavailable: ["CHF"] })).toEqual([
      { kind: "valueUnavailable", currencies: ["CHF"] },
    ]);
  });

  it("picks the lowest and the highest real price in the range for the text alternative", () => {
    expect(priceExtremes(PRICE_HISTORY)).toEqual({ low: PRICE_HISTORY.points[0], high: PRICE_HISTORY.points[3] });
    // A price from before the range does not count; one price, or all equal, says nothing.
    const before = { day: "2026-09-01", price: "1.00", kind: "PROVIDER" as const };
    expect(priceExtremes({ ...PRICE_HISTORY, points: [before, ...PRICE_HISTORY.points] })?.low).toEqual(
      PRICE_HISTORY.points[0],
    );
    expect(priceExtremes({ ...PRICE_HISTORY, points: PRICE_HISTORY.points.slice(0, 1) })).toBeNull();
    const flat = PRICE_HISTORY.points.map((p) => ({ ...p, price: "5.00" }));
    expect(priceExtremes({ ...PRICE_HISTORY, points: flat })).toBeNull();
  });
});

describe("the axes and the pointer", () => {
  it("fits the price axis to the data, not from zero, over the line, the cost and the trades", () => {
    const option = build();
    expect(PRICE_AXIS_SCALE).toBe(true);
    expect(option.yAxis[0]).toMatchObject({ type: "value", scale: true, boundaryGap: ["8%", "8%"] });
    expect(option.yAxis[0]).not.toHaveProperty("min");
    // The average cost and the priced trades are on the same axis, so its bounds take them in.
    const onPriceAxis = seriesOf(option).filter((s) => (s.yAxisIndex ?? 0) === 0);
    const values = onPriceAxis.flatMap((s) => s.data.map(([, v]) => v)).filter((v) => v !== null);
    expect(values).toContain(95.5); // the cost and the purchase, below every close
    expect(option.yAxis[2]).toMatchObject({ show: false, min: 0, max: 1 });
  });

  it("puts the value of the position on its own axis on the right, from zero, with no grid", () => {
    const option = build();
    expect(option.yAxis).toHaveLength(3);
    expect(option.yAxis[1]).toMatchObject({ type: "value", position: "right", min: VALUE_AXIS_MIN, splitNumber: 3 });
    expect(VALUE_AXIS_MIN).toBe(0);
    expect(option.yAxis[1].splitLine).toEqual({ show: false }); // one grid: the price's
    const compact = new Intl.NumberFormat("it", { notation: "compact", maximumFractionDigits: 1 });
    expect(option.yAxis[1].axisLabel?.formatter?.(2_500_000)).toBe(compact.format(2_500_000)); // as the dashboard's
  });

  it("is a time axis from the first sample day to the valuation day, its labels by width", () => {
    const option = build();
    expect(option.xAxis).toMatchObject({ type: "time", min: t("2026-10-01"), max: t("2026-10-24") });
    const many = { days: Array.from({ length: 30 }, (_, i) => ({ ...DAYS[1], day: `2026-09-${String(i + 1).padStart(2, "0")}` })) };
    expect(build(many, 320).xAxis.axisLabel.customValues).toHaveLength(3);
    expect(build(many, 390).xAxis.axisLabel.customValues).toHaveLength(5);
    expect(build(many, 1100).xAxis.axisLabel.customValues).toHaveLength(7);
    expect(build(many, 320).xAxis.axisLabel.formatter(t("2026-09-01"))).toBe("1 set");
  });

  it("starts the axis at the first trade when it comes before the first sample day (WEEK, MONTH)", () => {
    // MAX on a weekly series: the purchase on Wednesday 8 January, the first Sunday the 12th.
    const days = [
      { ...DAYS[0], day: "2025-01-12" },
      { ...DAYS[1], day: "2025-01-19" },
    ];
    const markers = [
      { ...PRICE_HISTORY.markers[0], day: "2025-01-08" },
      { ...PRICE_HISTORY.markers[0], day: "2025-01-15", kind: "INCOME" as const, price: null },
    ];
    const option = build({ step: "WEEK", days, markers, first_day: "2025-01-12" });
    expect(option.xAxis).toMatchObject({ min: t("2025-01-08"), max: t("2025-01-19") });
    expect(option.xAxis.axisLabel.customValues[0]).toBe(t("2025-01-08"));
    const buy = seriesOf(option).find((s) => s.symbol === "triangle") as Series;
    expect(buy.data).toEqual([[t("2025-01-08"), 95.5]]); // on its own day, not at the edge
    // The lines still start on the first sample day.
    const cost = seriesOf(option).find((s) => s.step === "end") as Series;
    expect(cost.data[0][0]).toBe(t("2025-01-12"));
    // With every trade inside the sample days the axis is as before.
    expect(build().xAxis.min).toBe(t("2026-10-01"));
  });

  it("lifts the bottom row of trades clear of the axis line, a little larger", () => {
    const row = seriesOf(build()).filter((s) => s.yAxisIndex === 2 && s.symbol !== "none");
    expect(row.map((s) => s.symbol)).toEqual(["circle", "diamond"]);
    for (const s of row) {
      expect(s).toMatchObject({ symbolSize: BOTTOM_SIZE, symbolOffset: [0, -BOTTOM_LIFT] });
    }
    expect(BOTTOM_LIFT - BOTTOM_SIZE / 2).toBeGreaterThanOrEqual(6); // its lowest point 6 px up
  });

  it("gives the pointer every sample day on the hidden axis, and no tooltip, zoom or visual map", () => {
    const option = build();
    const days = seriesOf(option).at(-1) as Series;
    expect(days.yAxisIndex).toBe(2);
    expect(days.data.map(([time]) => time)).toEqual(DAYS.map((d) => t(d.day)));
    expect(days.lineStyle?.opacity).toBe(0);
    const keys = keysOf(option);
    for (const key of ["tooltip", "dataZoom", "visualMap", "markArea"]) expect(keys).not.toContain(key);
    expect(seriesOf(option).every((s) => s.silent)).toBe(true);
    expect(option.xAxis.axisPointer).toMatchObject({ show: true, snap: true, label: { show: false } });
    expect(option.axisPointer).toEqual({ triggerOn: "mousemove|click", triggerTooltip: false });
  });

  it("takes every colour from the theme", () => {
    const colours = JSON.stringify(build()).match(/#[0-9a-f]{3,6}\b/gi) ?? [];
    expect(new Set(colours)).toEqual(new Set(["#000001", "#000002", "#000003", "#000004", "#fff", "#555"]));
  });

  it("turns the pointer's time into the nearest sample day (mouse and tap alike)", () => {
    expect(nearestDay(DAYS, t("2026-10-01"))).toBe(0);
    expect(nearestDay(DAYS, t("2026-10-24"))).toBe(DAYS.length - 1);
    expect(nearestDay(DAYS, t("2026-10-09"))).toBe(3); // 10-05 is nearer than 10-14
    expect(nearestDay(DAYS, t("2026-10-10"))).toBe(4);
    expect(nearestDay(DAYS, t("2030-01-01"))).toBe(DAYS.length - 1);
    expect(nearestDay(DAYS, t("2020-01-01"))).toBe(0);
    expect(nearestDay([], 0)).toBeNull();
  });
});

describe("the sources, the notes and the range", () => {
  it("says a day's source: a close, the last close, stale, manual, an earlier manual, none", () => {
    expect(DAYS.map(daySource)).toEqual([
      "none", "close", "lastClose", "close", "stale", "close", "manual", "manualEarlier",
    ]); // prettier-ignore
  });

  it("says each note from its own field, in order", () => {
    const all: PriceHistory = {
      ...PRICE_HISTORY,
      history_pending: true,
      history_unverified: 1,
      adjusted_suspect: true,
      pmc_unavailable: ["USD"],
      points: [],
      days: [DAYS[0]],
    };
    expect(priceNotes(all).map((n) => n.kind)).toEqual([
      "pending", "unverified", "suspect", "pmcUnavailable", "noPrice", "onePoint", "stale",
    ]); // prettier-ignore
    expect(priceNotes({ ...PRICE_HISTORY, stale: [] })).toEqual([]);
    const fourStale = Array.from({ length: 4 }, (_, i) => ({ start: `2026-0${i + 1}-01`, end: `2026-0${i + 1}-03` }));
    expect(priceNotes({ ...PRICE_HISTORY, stale: fourStale }).map((n) => n.kind)).toEqual([
      "stale", "stale", "staleMore",
    ]); // prettier-ignore
    expect(priceNotes({ ...PRICE_HISTORY, days: [], points: [] })).toEqual([{ kind: "stale", range: PRICE_HISTORY.stale[0] }]);
  });

  it("remembers its own range, since the first transaction by default", () => {
    expect(DEFAULT_PRICE_RANGE).toBe("MAX");
    expect(readPriceRange()).toBe("MAX");
    writePriceRange("6M");
    expect(window.localStorage.getItem(PRICE_RANGE_KEY)).toBe("6M");
    expect(readPriceRange()).toBe("6M");
    expect(window.localStorage.getItem("pt.historyRange")).toBeNull(); // not the dashboard's
    window.localStorage.setItem(PRICE_RANGE_KEY, "ALL");
    expect(readPriceRange()).toBe("MAX");
  });

  it("offers the dashboard's six ranges, the same array (D-209)", () => {
    expect(PRICE_RANGES).toBe(RANGES);
    expect(PRICE_RANGES).toEqual(["1M", "6M", "1Y", "3Y", "5Y", "MAX"]);
  });

  it("reads every range stored by 1.2.0-rc.1 as it was, and the new ones", () => {
    for (const stored of ["6M", "1Y", "MAX", "1M", "3Y", "5Y"]) {
      window.localStorage.setItem(PRICE_RANGE_KEY, stored);
      expect(readPriceRange()).toBe(stored);
    }
  });
});
