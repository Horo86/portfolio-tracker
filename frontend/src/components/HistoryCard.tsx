import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { api } from "../api/client";
import type { Account, HistoryRange, ValueHistory, ValuePoint } from "../api/types";
import type { ChartTheme } from "../chartOptions";
import { viewKey } from "../dashboard";
import { formatDay } from "../format/date";
import { formatMoney, signOf } from "../format/decimal";
import { type HistoryNote, historyNotes, RANGES, readRange, valueChart, writeRange } from "../historyChart";
import { HISTORY_TEXTS } from "../historyTexts";
import { useScreenTexts } from "../i18n";
import { useShownTheme } from "../theme";
import { ChartGuard } from "./ChartGuard";
import { TONE } from "./GainsCard";
import { RangeTabs } from "./RangeTabs";
import { LoadError } from "./Status";
import { Body, Head, Table, Td, Th, Tr } from "./Table";

// The library comes in the charts' own lazy chunk (D-138), as the dashboard's other charts.
const LazyChart = lazy(() => import("../charts/Chart"));

/** The value of the view over time (D-204): all accounts in the reporting currency, or one
 * account in its own. Asked once the figures are on screen: this card is rendered with them. */
function useValueHistory(account: Account | null, range: HistoryRange) {
  return useQuery({
    queryKey: [...viewKey(account, "history"), range],
    placeholderData: keepPreviousData, // a new range keeps the old chart until it arrives
    queryFn: ({ signal }) =>
      api<ValueHistory>(
        "GET",
        `${account ? `/accounts/${account.id}` : "/portfolio"}/history?range=${range}`,
        undefined,
        signal,
      ),
  });
}

type Props = { account: Account | null; search: string };

/** "Andamento nel tempo" (mockup 01, D-206): the value of the securities against the invested
 * capital, a range to choose, a readout written by the page instead of a tooltip (D-163), the
 * notes the route calls for and every point in a table. Lazy, with its texts, after the
 * figures: nothing of it is in the first screen (D-138). */
export default function HistoryCard({ account, search }: Props) {
  useScreenTexts(HISTORY_TEXTS);
  const { t } = useTranslation();
  const [range, setRange] = useState<HistoryRange>(readRange);
  const history = useValueHistory(account, range);
  const busy = history.isPlaceholderData;

  const choose = (next: HistoryRange) => {
    setRange(next);
    writeRange(next);
  };

  return (
    <section
      className={`card history-card${busy ? " history-busy" : ""}`}
      aria-labelledby="dashboard-history"
      aria-busy={busy || history.isPending}
    >
      <div className="history-head">
        <h2 id="dashboard-history">{t("history.heading")}</h2>
        <RangeTabs
          legend={t("history.period")}
          options={RANGES}
          value={range}
          label={(option) => t(`history.ranges.${option}`)}
          onChange={choose}
        />
      </div>
      {history.data ? (
        <HistoryView key={history.data.range} history={history.data} search={search} />
      ) : history.isError ? (
        <LoadError error={history.error} onRetry={() => void history.refetch()} level={3} />
      ) : (
        <HistoryPlaceholder />
      )}
    </section>
  );
}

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

function HistoryView({ history, search }: { history: ValueHistory; search: string }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const theme = useShownTheme();
  const { points, currency } = history;
  const [pointer, setPointer] = useState<number | null>(null);
  const money = (value: string, signed = false) => formatMoney(value, currency, locale, { signed });
  const build = useCallback(
    (colors: ChartTheme, animation: boolean, width: number) =>
      valueChart(points, colors, animation, width, locale),
    [points, locale],
  );
  const last = points.length - 1;
  const point = points[pointer ?? last] as ValuePoint | undefined;
  const notes = historyNotes(history);
  const first = points[0];

  return (
    <>
      {point && <Readout point={point} money={money} />}
      {(history.step === "WEEK" || history.step === "MONTH") && history.first_day && (
        <p className="muted small history-step">
          {t(`history.step.${history.step}`, { day: formatDay(history.first_day, locale) })}
        </p>
      )}
      {points.length >= 2 && (
        <>
          <ul className="history-legend" aria-hidden="true">
            <li>
              <span className="history-key history-key-securities" />
              {t("history.securities")}
            </li>
            <li>
              <span className="history-key history-key-invested" />
              {t("history.invested")}
            </li>
          </ul>
          <div className="history-chart-box">
            <ChartGuard>
              <Suspense fallback={null}>
                <LazyChart
                  build={build}
                  theme={theme}
                  className="history-chart"
                  onPointer={setPointer}
                />
              </Suspense>
            </ChartGuard>
          </div>
        </>
      )}
      {first && point && (
        <p className="small history-summary">
          {points.length === 1
            ? t("history.summaryOne", {
                day: formatDay(first.day, locale),
                securities: money(first.securities),
                invested: money(first.valued_cost),
              })
            : t("history.summary", {
                from: formatDay(first.day, locale),
                to: formatDay(points[last].day, locale),
                securitiesFrom: money(first.securities),
                securitiesTo: money(points[last].securities),
                investedFrom: money(first.valued_cost),
                investedTo: money(points[last].valued_cost),
              })}
        </p>
      )}
      {notes.length > 0 && (
        <ul className="history-notes muted small">
          {notes.map((note, i) => (
            <li key={`${note.kind}-${i}`}>
              <NoteText note={note} search={search} />
            </li>
          ))}
        </ul>
      )}
      {points.length > 0 && <PointsTable points={points} money={money} />}
    </>
  );
}

type Money = (value: string, signed?: boolean) => string;

/** The point under the pointer, else the valuation day: the server's figures, formatted. The
 * invested capital is the one drawn (`valued_cost`, the cost of the positions counted), so the
 * securities, the invested capital and the difference add up, also on a partial point. */
function Readout({ point, money }: { point: ValuePoint; money: Money }) {
  const { t, i18n } = useTranslation();
  return (
    <div className="history-readout">
      <p className="history-readout-main">
        <strong>{formatDay(point.day, i18n.language)}</strong>
        {" · "}
        {t("history.securities")} <strong className="num">{money(point.securities)}</strong>
      </p>
      <ul className="history-readout-list small">
        <li>
          {t("history.invested")} <span className="num">{money(point.valued_cost)}</span>
        </li>
        <li>
          {t("history.difference")}{" "}
          <span className={`num ${TONE[signOf(point.unrealized)]}`}>
            {money(point.unrealized, true)}
          </span>
        </li>
        {point.stale && <li>• {t("history.staleDay")}</li>}
        {point.partial && (
          <li>
            <span className="pill pill-warning">{t("accounts.partial")}</span>
          </li>
        )}
      </ul>
    </div>
  );
}

function NoteText({ note, search }: { note: HistoryNote; search: string }) {
  const { t, i18n } = useTranslation();
  const day = (value: string) => formatDay(value, i18n.language);
  switch (note.kind) {
    case "pending":
      return t("history.notes.pending");
    case "unverified":
      return t("history.notes.unverified", { count: note.count });
    case "fxStart":
      return t("history.notes.fxStart", { day: day(note.day), currency: note.currency });
    case "unavailable":
      return t("history.notes.unavailable", { currency: note.currencies.join(", ") });
    case "onePoint":
      return t("history.notes.onePoint");
    case "stale":
      return note.range.start === note.range.end
        ? t("history.notes.staleOneDay", { day: day(note.range.start) })
        : t("history.notes.stale", { from: day(note.range.start), to: day(note.range.end) });
    case "staleMore":
      return t("history.notes.staleMore", { count: note.count });
    case "estimated": {
      // The holdings list filtered as the banner's line does (D-175 (1)), in the same view.
      const filtered = new URLSearchParams([...new URLSearchParams(search), ["source", "none"]]);
      return (
        <Link to={{ pathname: "/holdings", search: `?${filtered}` }}>
          {t("history.notes.estimated", { count: note.count })}
        </Link>
      );
    }
  }
}

/** Every point as the route sampled it, oldest first: the last row is the valuation day. The
 * invested capital is `valued_cost`, as in the readout.
 * The rows are made only once the table is opened. */
function PointsTable({ points, money }: { points: ValuePoint[]; money: Money }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const stale = points.some((p) => p.stale);
  return (
    <details className="history-table" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{t("history.table.show")}</summary>
      {open && (
        <>
          <Table cards className="data">
            <caption className="visually-hidden">{t("history.table.caption")}</caption>
            <Head>
              <Tr>
                <Th scope="col">{t("history.table.day")}</Th>
                <Th scope="col" className="num">
                  {t("history.securities")}
                </Th>
                <Th scope="col" className="num">
                  {t("history.invested")}
                </Th>
                <Th scope="col" className="num">
                  {t("history.difference")}
                </Th>
              </Tr>
            </Head>
            <Body>
              {points.map((p) => (
                <Tr key={p.day}>
                  <Th scope="row">
                    {formatDay(p.day, i18n.language)}
                    {p.stale && (
                      <>
                        {" "}
                        <span aria-hidden="true">•</span>
                        <span className="visually-hidden">{t("history.staleDay")}</span>
                      </>
                    )}
                  </Th>
                  <Td className="num" label={t("history.securities")}>
                    {money(p.securities)}
                  </Td>
                  <Td className="num" label={t("history.invested")}>
                    {money(p.valued_cost)}
                  </Td>
                  <Td className="num" label={t("history.difference")}>
                    {money(p.unrealized, true)}
                  </Td>
                </Tr>
              ))}
            </Body>
          </Table>
          {stale && <p className="muted small">{t("history.table.staleLegend")}</p>}
        </>
      )}
    </details>
  );
}
