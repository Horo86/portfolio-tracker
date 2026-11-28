import { describe, expect, it } from "vitest";

import type { ValueHistory } from "./api/types";
import {
  axisLabel,
  historyNotes,
  labelCount,
  labelIndices,
  RANGE_KEY,
  readRange,
  VALUE_AXIS_MIN,
  valueChart,
  writeRange,
} from "./historyChart";
import { HISTORY, POINT } from "./test/history";

const THEME = { colors: ["#000001", "#000002", "#000003", "#000004"], surface: "#fff", muted: "#555" };

const keysOf = (node: unknown): string[] =>
  node === null || typeof node !== "object"
    ? []
    : Object.entries(node).flatMap(([key, value]) => [key, ...keysOf(value)]);

describe("the history chart's option (D-206)", () => {
  const option = valueChart(HISTORY.points, THEME, true, 800, "it");

  it("draws two solid lines in the theme's first two chart colours, the second thinner", () => {
    const [securities, invested] = option.series;
    expect(securities.data).toEqual([29000, 29500.5, 30214.4]);
    expect(invested.data).toEqual([25000, 25640, 25640]); // valued_cost, the line drawn (Q4)
    expect([securities.lineStyle.color, invested.lineStyle.color]).toEqual(["#000001", "#000002"]);
    expect([securities.lineStyle.type, invested.lineStyle.type]).toEqual(["solid", "solid"]);
    expect([securities.lineStyle.width, invested.lineStyle.width]).toEqual([2.5, 1.5]);
    expect(securities.areaStyle?.color).toBe("#000001");
  });

  it("takes every colour from the theme, and has no tooltip, zoom or visual map (D-163)", () => {
    const colours = JSON.stringify(option).match(/#[0-9a-f]{3,6}\b/gi) ?? [];
    expect(new Set(colours)).toEqual(new Set(["#000001", "#000002", "#555"]));
    const keys = keysOf(option);
    for (const key of ["tooltip", "dataZoom", "visualMap", "markArea"]) {
      expect(keys).not.toContain(key);
    }
    expect(option.series.every((s) => s.silent)).toBe(true);
    expect(option.xAxis.axisPointer).toMatchObject({ show: true, snap: true, label: { show: false } });
    expect(option.axisPointer).toEqual({ triggerOn: "mousemove|click", triggerTooltip: false });
  });

  it("starts the value axis at zero as mockup 01, from one constant", () => {
    expect(VALUE_AXIS_MIN).toBe(0);
    expect(option.yAxis.min).toBe(VALUE_AXIS_MIN);
  });

  it("chooses the labels by width: 3 at 320 px, 5 at 390 px, 7 on a wide card", () => {
    expect([labelCount(320), labelCount(390), labelCount(768), labelCount(1100)]).toEqual([3, 5, 5, 7]);
    expect(labelIndices(367, 3)).toEqual([0, 183, 366]);
    expect(labelIndices(2, 5)).toEqual([0, 1]);
    const narrow = valueChart(Array(30).fill(POINT), THEME, false, 320, "it");
    const shown = Array.from({ length: 30 }, (_, i) => narrow.xAxis.axisLabel.interval(i));
    expect(shown.filter(Boolean)).toHaveLength(3);
    expect(narrow.animation).toBe(false);
  });

  it("names the day over a short span, the month over a longer one", () => {
    expect(axisLabel("2026-10-24", true, "it")).toBe("24 ott");
    expect(axisLabel("2026-10-24", false, "en")).toBe("Oct 2026");
    expect(option.xAxis.axisLabel.formatter("2026-10-22")).toBe("22 ott");
    const long = valueChart(
      [{ ...POINT, day: "2021-10-31" }, POINT],
      THEME,
      true,
      800,
      "it",
    );
    expect(long.xAxis.axisLabel.formatter("2021-10-31")).toBe("ott 2021");
  });
});

describe("the history notes, each from its own field", () => {
  const notes = (history: Partial<ValueHistory>) =>
    historyNotes({ ...HISTORY, ...history }).map((note) => note.kind);

  it("says nothing for a plain series", () => {
    expect(notes({})).toEqual([]);
  });

  it("names each case from its field", () => {
    expect(notes({ history_pending: true })).toEqual(["pending"]);
    expect(notes({ history_unverified: 2 })).toEqual(["unverified"]);
    expect(notes({ start_currency: "USD" })).toEqual(["fxStart"]);
    expect(notes({ unavailable_currencies: ["GBP"], partial: true })).toEqual(["unavailable"]);
    expect(notes({ estimated: ["a", "b"] })).toEqual(["estimated"]);
    expect(notes({ stale: [{ start: "2026-07-01", end: "2026-07-10" }] })).toEqual(["stale"]);
  });

  it("past three stale ranges says two and how many more", () => {
    const range = { start: "2026-07-01", end: "2026-07-10" };
    expect(notes({ stale: [range, range, range] })).toEqual(["stale", "stale", "stale"]);
    const four = historyNotes({ ...HISTORY, stale: [range, range, range, range] });
    expect(four.map((n) => n.kind)).toEqual(["stale", "stale", "staleMore"]);
    expect(four[2]).toEqual({ kind: "staleMore", count: 2 });
  });

  it("zero points is not one point: the one-day note only for exactly one", () => {
    expect(notes({ points: [] })).toEqual([]);
    expect(notes({ points: [], unavailable_currencies: ["USD"] })).toEqual(["unavailable"]);
    expect(notes({ points: [POINT] })).toEqual(["onePoint"]);
    expect(notes({ points: [POINT, POINT] })).toEqual([]);
  });
});

describe("the range remembered in this browser", () => {
  it("defaults to 1Y, keeps a valid choice and ignores anything else", () => {
    expect(readRange()).toBe("1Y");
    writeRange("5Y");
    expect(window.localStorage.getItem(RANGE_KEY)).toBe("5Y");
    expect(readRange()).toBe("5Y");
    window.localStorage.setItem(RANGE_KEY, "10Y");
    expect(readRange()).toBe("1Y");
  });
});
