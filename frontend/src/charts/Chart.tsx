import type { EChartsCoreOption } from "echarts/core";
import { useEffect, useRef, useState } from "react";

import { animate, type ChartTheme, chartTheme } from "../chartOptions";
import { init } from "./echarts";

export type ChartProps = {
  // The option for the colors of the theme in use, with or without animation, for the chart's
  // width in CSS pixels (a builder that does not need it ignores it).
  build: (theme: ChartTheme, animation: boolean, width: number) => object;
  theme?: string; // the user's theme, on the chart itself, so its colors are right at once
  className: string;
  // The point under the axis pointer (mouse, tap), or null once the pointer leaves (D-206):
  // the page writes it in its own readout, never in a tooltip (D-163).
  onPointer?: (index: number | null) => void;
};

// The width is passed rounded, so a window being resized does not rebuild at every pixel.
const WIDTH_STEP = 16;
const rounded = (width: number) => Math.round(width / WIDTH_STEP) * WIDTH_STEP;

type PointerEvent = { axesInfo?: { value?: unknown }[] };

/** One ECharts chart, drawn as SVG (D-153). Hidden from screen readers and never focused: the
 * table beside it says the same in words and figures. Loaded lazily, in the echarts chunk. */
export default function Chart({ build, theme, className, onPointer }: ChartProps) {
  const ref = useRef<HTMLDivElement>(null);
  const chart = useRef<ReturnType<typeof init> | null>(null);
  const pointer = useRef(onPointer);
  const [width, setWidth] = useState(0);
  // What the last draw was for: a redraw for a new width alone (the window resized, a
  // scrollbar appeared) is not animated, so a line is never revealed again from the left.
  const drawnFor = useRef<{ build: ChartProps["build"]; theme?: string } | null>(null);

  useEffect(() => {
    pointer.current = onPointer;
  }, [onPointer]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const drawn = init(element, null, { renderer: "svg" });
    chart.current = drawn;
    setWidth(rounded(element.clientWidth));
    // The axis pointer of a line chart (D-206): its point, by index, or none once it leaves.
    drawn.on?.("updateAxisPointer", (event: unknown) => {
      const value = (event as PointerEvent).axesInfo?.[0]?.value;
      pointer.current?.(typeof value === "number" ? value : null);
    });
    // The card's width follows the window: the chart follows the card.
    const observer = new ResizeObserver(() => {
      drawn.resize();
      setWidth(rounded(element.clientWidth));
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      drawn.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    const element = ref.current;
    if (!element || !chart.current) return;
    const colors = chartTheme(element);
    // Without its tokens (the stylesheet not loaded) a chart would be invisible: none then.
    if (colors.colors.some((color) => !color)) return;
    // Its width arrives with the next render: one draw then, not an animation started twice.
    if (width === 0 && element.clientWidth > 0) return;
    // Reduced motion is read at each draw: a change applies from the next one.
    const resized = drawnFor.current?.build === build && drawnFor.current.theme === theme;
    drawnFor.current = { build, theme };
    const option = build(colors, animate() && !resized, width);
    chart.current.setOption(option as EChartsCoreOption, true);
  }, [build, theme, width]);

  return <div ref={ref} className={`chart ${className}`} data-theme={theme} aria-hidden="true" />;
}
