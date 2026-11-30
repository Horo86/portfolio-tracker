import { lazy, type ReactNode, Suspense } from "react";
import { useTranslation } from "react-i18next";

import type { ChartProps } from "../charts/Chart";
import { formatDay } from "../format/date";
import type { HistoryNote } from "../historyChart";
import { ChartGuard } from "./ChartGuard";

// The parts both history cards use (D-206, D-207): the dashboard's and the price chart of a
// security's page. Apart from the cards, so the holding page never loads the dashboard's card
// nor the dashboard the holding's.

// The library comes in the charts' own lazy chunk (D-138), as the dashboard's other charts.
const LazyChart = lazy(() => import("../charts/Chart"));

/** The room of the readout and the chart while the history is asked: the same height as
 * when they are drawn, so nothing below moves when they arrive. */
export function HistoryPlaceholder() {
  return (
    <div aria-hidden="true">
      <div className="history-readout" />
      <div className="history-chart-box history-chart-placeholder" />
    </div>
  );
}

/** A card's room while its chunk loads: heading, readout and chart at their final height. */
export function HistorySkeleton({ className = "" }: { className?: string }) {
  return (
    <section className={`card history-card history-skeleton ${className}`.trim()} aria-hidden="true">
      <div className="history-head">
        <div className="history-skeleton-title" />
      </div>
      <div className="history-readout" />
      <div className="history-chart-box history-chart-placeholder" />
    </section>
  );
}

/** The chart in its box, hidden from readers; a chart that cannot load or draw shows nothing. */
export function ChartBox(props: ChartProps) {
  return (
    <div className="history-chart-box">
      <ChartGuard>
        <Suspense fallback={null}>
          <LazyChart {...props} />
        </Suspense>
      </ChartGuard>
    </div>
  );
}

/** "Un punto per settimana (la domenica), dal …" for a sampled series. */
export function StepCaption({ step, firstDay }: { step: string; firstDay: string | null }) {
  const { t, i18n } = useTranslation();
  if ((step !== "WEEK" && step !== "MONTH") || !firstDay) return null;
  return (
    <p className="muted small history-step">
      {t(`history.step.${step}`, { day: formatDay(firstDay, i18n.language) })}
    </p>
  );
}

type SharedKind = "pending" | "unverified" | "onePoint" | "stale" | "staleMore";

/** The notes both cards say alike, from the same fields of their routes. */
export function SharedNote({ note }: { note: Extract<HistoryNote, { kind: SharedKind }> }) {
  const { t, i18n } = useTranslation();
  const day = (value: string) => formatDay(value, i18n.language);
  switch (note.kind) {
    case "pending":
      return t("history.notes.pending");
    case "unverified":
      return t("history.notes.unverified", { count: note.count });
    case "onePoint":
      return t("history.notes.onePoint");
    case "stale":
      return note.range.start === note.range.end
        ? t("history.notes.staleOneDay", { day: day(note.range.start) })
        : t("history.notes.stale", { from: day(note.range.start), to: day(note.range.end) });
    case "staleMore":
      return t("history.notes.staleMore", { count: note.count });
  }
}

/** A long table in a box of its own height that scrolls, its header kept in view (D-209): a
 * named region a keyboard can reach and scroll, never a list that makes the page endless. */
export function ScrollBox({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="history-scroll" role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  );
}
