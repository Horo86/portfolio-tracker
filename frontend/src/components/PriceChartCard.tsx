import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { ACCOUNTS_KEY } from "../accounts";
import { api } from "../api/client";
import type { Account, PriceDay, PriceHistory, PriceMarker, PriceRange } from "../api/types";
import type { ChartTheme } from "../chartOptions";
import { formatDay } from "../format/date";
import { formatMoney, formatQuantity } from "../format/decimal";
import { quotePrice } from "../format/quotePrice";
import { HISTORY_TEXTS, PRICE_HISTORY_TEXTS } from "../historyTexts";
import { useScreenTexts } from "../i18n";
import {
  daySource,
  nearestDay,
  PRICE_RANGES,
  type PriceNote,
  priceChart,
  priceExtremes,
  priceNotes,
  readPriceRange,
  writePriceRange,
} from "../priceChart";
import { useShownTheme } from "../theme";
import { ChartBox, HistoryPlaceholder, SharedNote, StepCaption } from "./historyParts";
import { RangeTabs } from "./RangeTabs";
import { LoadError } from "./Status";
import { Body, Head, Table, Td, Th, Tr } from "./Table";

/** The price of one security over the range (D-204): over every account, or in the one in
 * view. Under the accounts' key, so whatever refreshes the holding's figures (a transaction, a
 * manual price, the security's edit) refreshes the chart too. */
function usePriceHistory(account: Account | null, assetId: string, range: PriceRange) {
  return useQuery({
    queryKey: [...ACCOUNTS_KEY, account?.id ?? "all", "assetHistory", assetId, range],
    placeholderData: keepPreviousData, // a new range keeps the old chart until it arrives
    queryFn: ({ signal }) =>
      api<PriceHistory>(
        "GET",
        `${account ? `/accounts/${account.id}` : "/portfolio"}/assets/${assetId}/history?range=${range}`,
        undefined,
        signal,
      ),
  });
}

type Props = {
  account: Account | null; // null: every account
  accounts: Account[];
  assetId: string;
  bond: boolean; // its income is a coupon
  search: string; // the view's, for the link to the manual prices
};

/** "Prezzo e prezzo medio di carico" (mockup 03, D-207): the price the totals used, straight
 * solid between two provider closes and dashed otherwise, the average cost, the trades as
 * symbols, a readout instead of a tooltip (D-163), the notes and every day and trade in a
 * table. Lazy, with its texts, after the holding's figures: nothing of it is in the first
 * screen (D-138). */
export default function PriceChartCard({ account, accounts, assetId, bond, search }: Props) {
  useScreenTexts(HISTORY_TEXTS);
  useScreenTexts(PRICE_HISTORY_TEXTS);
  const { t } = useTranslation();
  const [range, setRange] = useState<PriceRange>(readPriceRange);
  const history = usePriceHistory(account, assetId, range);
  const busy = history.isPlaceholderData;

  const choose = (next: PriceRange) => {
    setRange(next);
    writePriceRange(next);
  };

  return (
    <section
      className={`card history-card price-card${busy ? " history-busy" : ""}`}
      aria-labelledby="holding-price-history"
      aria-busy={busy || history.isPending}
    >
      <div className="history-head">
        <h2 id="holding-price-history">{t("priceHistory.heading")}</h2>
        <RangeTabs
          legend={t("history.period")}
          options={PRICE_RANGES}
          value={range}
          label={(option) => t(`history.ranges.${option}`)}
          onChange={choose}
        />
      </div>
      {history.data ? (
        <PriceView
          key={history.data.range}
          history={history.data}
          account={account}
          accounts={accounts}
          bond={bond}
          search={search}
        />
      ) : history.isError ? (
        <LoadError error={history.error} onRetry={() => void history.refetch()} level={3} />
      ) : (
        <HistoryPlaceholder />
      )}
    </section>
  );
}

type Price = (value: string) => string;
type Money = (value: string) => string;

type ViewProps = {
  history: PriceHistory;
  account: Account | null;
  accounts: Account[];
  bond: boolean;
  search: string;
};

function PriceView({ history, account, accounts, bond, search }: ViewProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const theme = useShownTheme();
  const { days, markers } = history;
  const [pointer, setPointer] = useState<number | null>(null);
  const unit = { quote_unit: history.quote_unit, quote_currency: history.currency };
  const price: Price = (value) => quotePrice(t, unit, value, locale);
  const money: Money = (value) => formatMoney(value, history.value_currency, locale);
  const build = useCallback(
    (colors: ChartTheme, animation: boolean, width: number) =>
      priceChart(history, colors, animation, width, locale),
    [history, locale],
  );
  // The axis pointer gives the time under it (a time axis): the nearest sample day.
  const onPointer = useCallback(
    (value: number | null) => setPointer(value === null ? null : nearestDay(days, value)),
    [days],
  );
  const last = days.length - 1;
  const day = days[pointer ?? last] as PriceDay | undefined;
  const notes = priceNotes(history);
  const first = days[0];
  const kinds = new Set(markers.map((m) => m.kind));
  const dashed = history.segments.some((s) => s.style === "DASHED");
  const valued = days.filter((d) => d.value !== null);
  const extremes = priceExtremes(history);

  return (
    <>
      {day && <Readout day={day} markers={markers} price={price} money={money} bond={bond} />}
      <StepCaption step={history.step} firstDay={history.first_day} />
      {days.length >= 2 && (
        <>
          <ul className="history-legend" aria-hidden="true">
            <li>
              <span className="history-key history-key-securities" />
              {t("priceHistory.price")}
            </li>
            {history.pmc_unavailable.length === 0 && (
              <li>
                <span className="history-key history-key-invested" />
                {t("priceHistory.pmc")}
              </li>
            )}
            {valued.length > 0 && (
              <li>
                <span className="history-key price-key-value" />
                {t("priceHistory.valueKey", { currency: history.value_currency })}
              </li>
            )}
            {(["BUY", "SELL", "INCOME", "SPLIT"] as const)
              .filter((kind) => kinds.has(kind))
              .map((kind) => (
                <li key={kind}>
                  <span className={`price-marker price-marker-${kind.toLowerCase()}`} />
                  {kindLabel(t, kind, bond)}
                </li>
              ))}
            {dashed && (
              <li>
                <span className="history-key price-key-dashed" />
                {t("priceHistory.dashed")}
              </li>
            )}
          </ul>
          <ChartBox build={build} theme={theme} className="history-chart price-chart" onPointer={onPointer} />
        </>
      )}
      {first?.price && days[last].price && days.length >= 2 && (
        <p className="small history-summary">
          {t("priceHistory.summary", {
            from: formatDay(first.day, locale),
            to: formatDay(days[last].day, locale),
            priceFrom: price(first.price),
            priceTo: price(days[last].price),
          })}
        </p>
      )}
      {valued.length >= 2 && valued.at(-1)?.day === days[last].day && (
        <p className="small history-summary">
          {t("priceHistory.valueSummary", {
            from: formatDay(valued[0].day, locale),
            to: formatDay(days[last].day, locale),
            valueFrom: money(valued[0].value as string),
            valueTo: money(days[last].value as string),
          })}
        </p>
      )}
      {extremes && (
        <p className="small history-summary">
          {t("priceHistory.extremes", {
            low: price(extremes.low.price),
            lowDay: formatDay(extremes.low.day, locale),
            high: price(extremes.high.price),
            highDay: formatDay(extremes.high.day, locale),
          })}
        </p>
      )}
      {notes.length > 0 && (
        <ul className="history-notes muted small">
          {notes.map((note, i) => (
            <li key={`${note.kind}-${i}`}>
              <NoteText note={note} currency={history.currency} assetId={history.asset_id} search={search} />
            </li>
          ))}
        </ul>
      )}
      {days.length > 0 && (
        <DataTables
          days={days}
          markers={markers}
          price={price}
          bond={bond}
          accountName={account ? null : (id) => accounts.find((a) => a.id === id)?.name ?? "—"}
        />
      )}
    </>
  );
}

type T = ReturnType<typeof useTranslation>["t"];

/** A trade's name: "Acquisto", "Vendita", "Dividendo" or "Cedola", "Frazionamento 2:1". */
function kindLabel(t: T, kind: PriceMarker["kind"], bond: boolean, marker?: PriceMarker) {
  switch (kind) {
    case "BUY":
      return t("types.BUY");
    case "SELL":
      return t("types.SELL");
    case "INCOME":
      return t(bond ? "types.COUPON" : "types.DIVIDEND");
    case "SPLIT":
      return marker?.ratio
        ? t("priceHistory.trades.split", { ratio: `${marker.ratio.new}:${marker.ratio.old}` })
        : t("types.STOCK_SPLIT");
  }
}

type ReadoutProps = { day: PriceDay; markers: PriceMarker[]; price: Price; money: Money; bond: boolean };

/** The day under the pointer, else the valuation day: the price the totals used, said by its
 * source (D-207), the average cost and that day's trades, from the server's figures. */
function Readout({ day, markers, price, money, bond }: ReadoutProps) {
  const { t, i18n } = useTranslation();
  const date = (value: string) => formatDay(value, i18n.language);
  const source = daySource(day);
  const value = day.price ? <strong className="num">{price(day.price)}</strong> : null;
  const priceDay = day.price_day ? date(day.price_day) : "";
  const trades = markers.filter((m) => m.day === day.day);
  let main;
  switch (source) {
    case "close":
      main = <>{t("priceHistory.readout.close")} {value}</>;
      break;
    case "lastClose":
      main = (
        <>
          {t("priceHistory.readout.lastClose")} {value}{" "}
          {t("priceHistory.readout.lastCloseOf", { day: priceDay })}
        </>
      );
      break;
    case "manual":
      main = <>{t("priceHistory.readout.manual")} {value}</>;
      break;
    case "stale":
    case "manualEarlier":
      main = (
        <>
          {t("priceHistory.readout.gap")} {value}{" "}
          {t(source === "stale" ? "priceHistory.readout.staleOf" : "priceHistory.readout.manualOf", {
            day: priceDay,
          })}
        </>
      );
      break;
    case "none":
      main = t("priceHistory.readout.none");
      break;
  }
  return (
    <div className="history-readout">
      <p className="history-readout-main">
        <strong>{date(day.day)}</strong>
        {" · "}
        {main}
      </p>
      <ul className="history-readout-list small">
        {day.pmc !== null && (
          <li>
            {t("priceHistory.pmc")} <span className="num">{price(day.pmc)}</span>
          </li>
        )}
        {day.quantity !== null && (
          <li>
            {t("priceHistory.value")}{" "}
            {day.value !== null ? (
              <span className="num">{money(day.value)}</span>
            ) : (
              t("priceHistory.readout.valueNoRate")
            )}
            {" · "}
            {t(bond ? "priceHistory.nominal" : "priceHistory.units", {
              quantity: formatQuantity(day.quantity, i18n.language),
            })}
            {day.value !== null && day.value_partial && (
              <>
                {" "}
                <span className="pill pill-warning">{t("accounts.partial")}</span>
              </>
            )}
          </li>
        )}
        {trades.map((m) => (
          <li key={m.transaction_id}>{kindLabel(t, m.kind, bond, m)}</li>
        ))}
        {source === "stale" && <li>• {t("priceHistory.readout.outOfDate")}</li>}
      </ul>
    </div>
  );
}

type NoteProps = { note: PriceNote; currency: string; assetId: string; search: string };

function NoteText({ note, currency, assetId, search }: NoteProps) {
  const { t } = useTranslation();
  switch (note.kind) {
    case "suspect":
      return t("priceHistory.notes.suspect");
    case "pmcUnavailable":
      return t("priceHistory.notes.pmcUnavailable", {
        count: note.currencies.length,
        quote: currency,
        account: note.currencies.join(", "),
      });
    case "valueUnavailable":
      return t("priceHistory.notes.valueUnavailable", { currency: note.currencies.join(", ") });
    case "noPrice":
      return (
        <>
          {t("priceHistory.notes.noPrice")}{" "}
          <Link to={{ pathname: `/holdings/${assetId}/prices`, search }}>{t("holding.manualPrices")}</Link>
        </>
      );
    default:
      return <SharedNote note={note} />;
  }
}

type TablesProps = {
  days: PriceDay[];
  markers: PriceMarker[];
  price: Price;
  bond: boolean;
  accountName: ((id: string) => string) | null; // over all accounts only
};

/** Every sample day as the route sampled it, oldest first (the last row is the valuation
 * day), and every trade drawn: the chart's text alternative. Made only once opened. */
function DataTables({ days, markers, price, bond, accountName }: TablesProps) {
  const { t, i18n } = useTranslation();
  const date = (value: string) => formatDay(value, i18n.language);
  const [open, setOpen] = useState(false);
  const stale = days.some((d) => d.source === "STALE");
  const split = markers.some((m) => m.kind === "SPLIT");
  return (
    <details className="history-table" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{t("history.table.show")}</summary>
      {open && (
        <>
          <Table cards className="data">
            <caption className="visually-hidden">{t("priceHistory.table.caption")}</caption>
            <Head>
              <Tr>
                <Th scope="col">{t("history.table.day")}</Th>
                <Th scope="col" className="num">
                  {t("priceHistory.table.price")}
                </Th>
                <Th scope="col">{t("priceHistory.table.source")}</Th>
                <Th scope="col" className="num">
                  {t("priceHistory.pmc")}
                </Th>
              </Tr>
            </Head>
            <Body>
              {days.map((d) => (
                <Tr key={d.day}>
                  <Th scope="row">{date(d.day)}</Th>
                  <Td className="num" label={t("priceHistory.table.price")}>
                    {d.price ? price(d.price) : "—"}
                  </Td>
                  <Td label={t("priceHistory.table.source")}>
                    {t(`priceHistory.table.sources.${daySource(d)}`, {
                      day: d.price_day ? date(d.price_day) : "",
                    })}
                    {d.source === "STALE" && (
                      <>
                        {" "}
                        <span aria-hidden="true">•</span>
                        <span className="visually-hidden">{t("priceHistory.readout.outOfDate")}</span>
                      </>
                    )}
                  </Td>
                  <Td className="num" label={t("priceHistory.pmc")}>
                    {d.pmc ? price(d.pmc) : "—"}
                  </Td>
                </Tr>
              ))}
            </Body>
          </Table>
          {stale && <p className="muted small">{t("history.table.staleLegend")}</p>}
          {markers.length > 0 && (
            <>
              <h3 className="price-trades-heading">{t("priceHistory.trades.heading")}</h3>
              <Table cards className="data">
                <caption className="visually-hidden">{t("priceHistory.trades.heading")}</caption>
                <Head>
                  <Tr>
                    <Th scope="col">{t("history.table.day")}</Th>
                    <Th scope="col">{t("priceHistory.trades.kind")}</Th>
                    {accountName && <Th scope="col">{t("priceHistory.trades.account")}</Th>}
                    <Th scope="col" className="num">
                      {t("priceHistory.trades.price")}
                    </Th>
                  </Tr>
                </Head>
                <Body>
                  {markers.map((m) => (
                    <Tr key={m.transaction_id}>
                      <Th scope="row">{date(m.day)}</Th>
                      <Td label={t("priceHistory.trades.kind")}>
                        <span className={`price-marker price-marker-${m.kind.toLowerCase()}`} aria-hidden="true" />
                        {kindLabel(t, m.kind, bond, m)}
                      </Td>
                      {accountName && (
                        <Td label={t("priceHistory.trades.account")}>{accountName(m.account_id)}</Td>
                      )}
                      <Td className="num" label={t("priceHistory.trades.price")}>
                        {m.price ? price(m.price) : "—"}
                      </Td>
                    </Tr>
                  ))}
                </Body>
              </Table>
              {split && <p className="muted small">{t("priceHistory.trades.splitNote")}</p>}
            </>
          )}
        </>
      )}
    </details>
  );
}

