// ECharts for the dashboard (D-153, D-138): only the parts the charts use, drawn as SVG. This
// module and the library land in their own lazy chunk ("echarts…", vite.config.ts), loaded
// after the figures and tables, never with the first screen. The history card (D-206) adds the
// line chart and the axis pointer only: no tooltip (D-163), no zoom, no visual map.
import { BarChart, LineChart, PieChart } from "echarts/charts";
import { AriaComponent, AxisPointerComponent, GridComponent } from "echarts/components";
import { init, use as register } from "echarts/core";
import { SVGRenderer } from "echarts/renderers";

register([
  PieChart,
  BarChart,
  LineChart,
  GridComponent,
  AxisPointerComponent,
  AriaComponent,
  SVGRenderer,
]);

export { init };
