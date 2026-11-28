import { type UseQueryResult, useQueryClient } from "@tanstack/react-query";
import { lazy, type ReactNode, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { ACCOUNTS_KEY, useAccountInView, useAccounts } from "../accounts";
import { ApiError } from "../api/client";
import type { Account, AssetShare, Breakdown, Figures, Share, StaleFx } from "../api/types";
import { type ChartTheme, monthBars, shareBar, shareDonut, swatch } from "../chartOptions";
import type { ChartProps } from "../charts/Chart";
import { ChartGuard } from "../components/ChartGuard";
import { GainsCard, TONE } from "../components/GainsCard";
import { PageTitle } from "../components/PageTitle";
import { StateCard } from "../components/StateCard";
import { LoadError, Loading } from "../components/Status";
import { Body, Head, Table, Td, Th, Tr } from "../components/Table";
import {
  bestWorst,
  largest,
  type PriceNotice,
  priceNotices,
  uniquePairs,
  useBreakdown,
  useSummary,
} from "../dashboard";
import { formatDay, formatMonth, formatMonthShort } from "../format/date";
import { formatMoney, formatPercent, signOf } from "../format/decimal";
import { type HoldingRow, type HoldingsView, useHoldings } from "../holdings";
import { useMe } from "../session";
import { useShownTheme } from "../theme";
import { staleFxTexts } from "./Holdings";

// The charts and their library come in a lazy chunk of their own (D-138), after the figures.
const LazyChart = lazy(() => import("../charts/Chart"));
// The history card, its texts and its builders too (D-206): asked only with the figures.
const LazyHistoryCard = lazy(() => import("../components/HistoryCard"));

/** A chart in the theme on screen (dark included, followed live, D-176); nothing while its
 * chunk loads: the table beside it is there. */
function DrawnChart(props: Omit<ChartProps, "theme">) {
  const theme = useShownTheme();
  return (
    <ChartGuard>
      <Suspense fallback={null}>
        <LazyChart {...props} theme={theme} />
      </Suspense>
    </ChartGuard>
  );
}

/** Mockup 01: the figures, "Andamento nel tempo" (D-206) and the allocation and the income,
 * each beside its table (D-153). */
export default function Dashboard() {
  const { t } = useTranslation();
  const me = useMe().data;
  const list = useAccounts();
  const { account, accounts, search, pending } = useAccountInView();
  const loaded = !pending && list.data !== undefined;
  // Nothing to show before the first account, or while the view has no transaction: no
  // figures are asked for then.
  const empty = loaded && (account ? [account] : accounts).every((a) => a.transaction_count === 0);
  const ready = loaded && !empty;
  const summary = useSummary(account, ready);
  const holdings = useHoldings(account, ready);
  const breakdown = useBreakdown(account, ready);
  const marketData = me?.market_data ?? "ON";
  const greeting = { first: me?.first_name ?? "", last: me?.last_name ?? "" };
  const client = useQueryClient();
  const gone = summary.error instanceof ApiError && summary.error.code === "NOT_FOUND";

  // The account in view was deleted meanwhile (another tab): with the list read again it is no
  // longer found, and the view falls back to all accounts.
  useEffect(() => {
    if (gone) void client.invalidateQueries({ queryKey: ACCOUNTS_KEY, exact: true });
  }, [gone, client]);

  return (
    <>
      <PageTitle title={t("dashboard.heading")}>{t("dashboard.greeting", greeting)}</PageTitle>
      {list.isError && <LoadError error={list.error} onRetry={() => void list.refetch()} />}
      {!list.isError && (pending || list.isPending || (ready && summary.isPending)) && <Loading />}
      {empty && <Empty noAccounts={accounts.length === 0} one={Boolean(account)} search={search} />}
      {ready && summary.isError && (
        <LoadError error={summary.error} onRetry={() => void summary.refetch()} />
      )}
      {ready && summary.data && (
        <ViewFigures
          key={account?.id ?? "all"}
          figures={summary.data}
          account={account}
          accounts={accounts}
          holdings={holdings}
          breakdown={breakdown}
          marketData={marketData}
          search={search}
        />
      )}
    </>
  );
}

/** Mockup 19: before the first account, and a view with no transactions. The greeting stays
 * the page's heading (D-153), so the first card has none of its own. */
function Empty({ noAccounts, one, search }: { noAccounts: boolean; one: boolean; search: string }) {
  const { t } = useTranslation();
  if (noAccounts) {
    return (
      <StateCard
        icon="account"
        actions={
          // Accounts opens its "new account" dialog (state read once by that page).
          <Link to="/accounts" state={{ create: true }} className="button button-primary">
            {t("accounts.createFirst")}
          </Link>
        }
      >
        <p className="muted">{t("dashboard.noAccountsText")}</p>
        <ol className="state-steps" aria-label={t("dashboard.noAccountsSteps")}>
          <li>{t("dashboard.step1")}</li>
          <li>{t("dashboard.step2")}</li>
          <li>{t("dashboard.step3")}</li>
        </ol>
      </StateCard>
    );
  }
  return (
    <StateCard
      icon="holdings"
      heading={t(one ? "dashboard.noHoldingsOne" : "dashboard.noHoldingsAll")}
      actions={
        <>
          <Link to={{ pathname: "/holdings/existing", search }} className="button button-primary">
            {t("holdings.addExisting")}
          </Link>
          <Link to={{ pathname: "/import", search }} className="button">
            {t("dashboard.importFile")}
          </Link>
          <Link to={{ pathname: "/transactions/new", search }} className="button">
            {t("dashboard.addTransaction")}
          </Link>
        </>
      }
    >
      <p className="muted">{t("dashboard.noHoldingsText")}</p>
    </StateCard>
  );
}

type PartProps<T> = { query: UseQueryResult<T>; children: (data: T) => ReactNode };

/** A card's own answer: its figures, else its error with "Riprova", else loading. A failed
 * card leaves the others as they are. */
function Part<T>({ query, children }: PartProps<T>) {
  if (query.data !== undefined) return children(query.data);
  if (query.isError) {
    return <LoadError error={query.error} onRetry={() => void query.refetch()} level={3} />;
  }
  return <Loading />;
}

type SummaryData = Figures & { stale_fx: StaleFx[]; unavailable_currencies?: string[] };

type ViewFiguresProps = {
  figures: SummaryData;
  account: Account | null;
  accounts: Account[];
  holdings: UseQueryResult<HoldingsView>;
  breakdown: UseQueryResult<Breakdown>;
  marketData: "ON" | "OFF";
  search: string;
};

function ViewFigures(props: ViewFiguresProps) {
  const { figures, account, accounts, holdings, breakdown, marketData, search } = props;
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { currency, partial } = figures;
  const leftOut = figures.unavailable_currencies ?? [];
  const money = (value: string, signed = false) => formatMoney(value, currency, locale, { signed });
  const date = formatDay(figures.day, locale);
  const converted = !account && accounts.some((a) => a.currency !== currency);
  const pill = <span className="pill pill-warning">{t("accounts.partial")}</span>;

  return (
    <>
      <p className="muted">
        {account
          ? t("dashboard.viewOne", { name: account.name, currency, date })
          : t("dashboard.viewAll", { count: accounts.length, currency, date })}
      </p>
      {converted && <p className="muted small">{t("dashboard.fxNote")}</p>}

      <Banner
        notices={priceNotices(holdings.data?.rows ?? [], marketData)}
        staleFx={uniquePairs(figures.stale_fx)}
        partial={partial}
        leftOut={leftOut}
        currency={currency}
        search={search}
      />

      <div className="dashboard-cards">
        <section className="card figure-card" aria-labelledby="dashboard-total">
          <h2 id="dashboard-total" className="card-label">
            {t("dashboard.totalValue")}
          </h2>
          <p className="figure num">
            {money(figures.total_value)}
            {partial && pill}
          </p>
          <p className="muted small">
            {t("dashboard.totalLine", {
              securities: money(figures.securities_value),
              cash: money(figures.cash),
            })}
          </p>
        </section>
        <section className="card figure-card" aria-labelledby="dashboard-invested">
          <h2 id="dashboard-invested" className="card-label">
            {t("dashboard.invested")}
          </h2>
          <p className="figure num">
            {money(figures.invested_capital)}
            {/* Only an account left out takes cost away (D-73): a security without a rate
                is still at its cost in its account's currency. */}
            {leftOut.length > 0 && pill}
          </p>
          <p className="muted small">{t("dashboard.investedLine")}</p>
        </section>
        <section className="card figure-card figure-card-accent" aria-labelledby="dashboard-gain">
          <h2 id="dashboard-gain" className="card-label">
            {t("dashboard.gainNet")}
          </h2>
          <p className="figure num">
            {money(figures.gain_net, true)}
            {partial && pill}
          </p>
          <p className="small">
            {t("holding.gainLine", {
              gross: money(figures.gain_gross, true),
              taxes: money(figures.taxes),
            })}
          </p>
        </section>
      </div>

      {/* After the figures, in a chunk of its own; while it loads, a box of its own height. A
          card that cannot load shows nothing: the figures stay. */}
      <ChartGuard>
        <Suspense fallback={<HistorySkeleton />}>
          <LazyHistoryCard account={account} search={search} />
        </Suspense>
      </ChartGuard>

      <div className="dashboard-columns">
        <GainsCard
          gains={figures}
          currency={currency}
          incomeLabel={t("dashboard.incomeRow")}
          headingId="dashboard-gains"
          partial={partial}
        />
        <section className="card" aria-labelledby="dashboard-allocation">
          <h2 id="dashboard-allocation">{t("dashboard.allocationHeading")}</h2>
          <Part query={breakdown}>{(data) => <Allocation breakdown={data} search={search} />}</Part>
        </section>
        <section className="card" aria-labelledby="dashboard-best">
          <h2 id="dashboard-best">{t("dashboard.bestWorstHeading")}</h2>
          <p className="muted small">{t("dashboard.bestWorstIntro")}</p>
          <Part query={holdings}>{(data) => <BestWorst rows={data.rows} search={search} />}</Part>
        </section>
        <section className="card" aria-labelledby="dashboard-income">
          <h2 id="dashboard-income">{t("dashboard.incomeHeading")}</h2>
          <Part query={breakdown}>
            {(data) => (
              <>
                <LeftOut breakdown={data} />
                <Income breakdown={data} />
              </>
            )}
          </Part>
          <p className="muted small">{t("dashboard.incomeAccrued")}</p>
        </section>
      </div>
    </>
  );
}

/** The history card's room while its chunk and texts load (D-206): no text of its own yet,
 * the same height as the card being asked, so the cards below do not move. */
function HistorySkeleton() {
  return (
    <section className="card history-card history-skeleton" aria-hidden="true">
      <div className="history-head">
        <div className="history-skeleton-title" />
      </div>
      <div className="history-readout" />
      <div className="history-chart-box history-chart-placeholder" />
    </section>
  );
}

type BannerProps = {
  notices: ReturnType<typeof priceNotices>;
  staleFx: StaleFx[];
  partial: boolean;
  leftOut: string[]; // account currencies without a rate (D-73)
  currency: string;
  search: string;
};

/** What needs the user (D-153 (6)): each line of a security leads to its detail, where its
 * price notes and "enter a price by hand" are. */
function Banner({ notices, staleFx, partial, leftOut, currency, search }: BannerProps) {
  const { t, i18n } = useTranslation();
  const { shown, more, pending, noSource, off } = notices;
  // The holdings list with only the securities that have no price source (D-175 (1)).
  const noSourceSearch = `?${new URLSearchParams([...new URLSearchParams(search), ["source", "none"]])}`;
  const lines = staleFxTexts(t, staleFx, i18n.language);
  if (partial) lines.unshift(t("accounts.partialNote"));
  if (leftOut.length > 0) {
    lines.splice(1, 0, t("holdings.leftOut", { currencies: leftOut.join(", "), currency }));
  }
  return (
    <>
      {off && <p className="notice">{t("holdings.pricesOff")}</p>}
      {(shown.length > 0 || noSource > 0 || lines.length > 0) && (
        <ul className="warnings">
          {noSource > 0 && (
            <li>
              <Link to={{ pathname: "/holdings", search: noSourceSearch }}>
                {t("dashboard.noSource", { count: noSource })}
              </Link>
            </li>
          )}
          {shown.map((notice) => (
            <li key={notice.row.asset_id}>
              <Link to={{ pathname: `/holdings/${notice.row.asset_id}`, search }}>
                {t("dashboard.noticeLine", { name: notice.row.name, text: noticeText(notice) })}
              </Link>
            </li>
          ))}
          {more > 0 && (
            <li>
              <Link to={{ pathname: "/holdings", search }}>
                {t("dashboard.noticeMore", { count: more })}
              </Link>
            </li>
          )}
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {pending > 0 && <p className="muted small">{t("dashboard.pending", { count: pending })}</p>}
    </>
  );

  function noticeText({ row, code, stale }: PriceNotice) {
    const parts = [];
    if (code) parts.push(t(`priceStatus.short.${code}`));
    if (stale && row.price_date) {
      parts.push(t(stale, { date: formatDay(row.price_date, i18n.language) }));
    }
    return parts.join(" · ");
  }
}

function Allocation({ breakdown, search }: { breakdown: Breakdown; search: string }) {
  const { t, i18n } = useTranslation();
  const typeName = (key: string) => (key === "CASH" ? t("dashboard.cash") : t(`assetTypes.${key}`));
  const { by_type: types, by_currency: currencies } = breakdown;
  const donut = useCallback(
    (theme: ChartTheme, animation: boolean) => shareDonut(types, theme, animation),
    [types],
  );
  const bar = useCallback(
    (theme: ChartTheme, animation: boolean) => shareBar(currencies, theme, animation),
    [currencies],
  );
  return (
    <>
      <div className="chart-pair">
        {types.length > 0 && <DrawnChart build={donut} className="chart-donut" />}
        <ShareTable
          caption={t("dashboard.byType")}
          first={t("holdings.type")}
          parts={types}
          currency={breakdown.currency}
          label={(part) => typeName(part.key)}
        />
      </div>
      <ShareTable
        caption={t("dashboard.byCurrency")}
        first={t("holdings.currency")}
        parts={currencies}
        currency={breakdown.currency}
        label={(part) => part.key}
        chart={currencies.length > 0 && <DrawnChart build={bar} className="chart-bar" />}
      />
      <AssetTable parts={breakdown.by_asset} currency={breakdown.currency} search={search} />
      {signOf(breakdown.negative_cash) < 0 && (
        <p className="muted small">
          {t("dashboard.negativeCash", {
            amount: formatMoney(breakdown.negative_cash, breakdown.currency, i18n.language),
          })}
        </p>
      )}
      <LeftOut breakdown={breakdown} />
      {/* Accounts left out are said above; otherwise a security without a rate. */}
      {breakdown.partial && breakdown.unavailable_currencies.length === 0 && (
        <p className="muted small">{t("dashboard.allocationPartial")}</p>
      )}
    </>
  );
}

type ShareTableProps = {
  caption: string;
  first: string;
  parts: Share[];
  currency: string;
  label: (part: Share) => string;
  chart?: ReactNode; // drawn between the caption and the table
};

function ShareTable({ caption, first, parts, currency, label, chart }: ShareTableProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  // With a chart, the caption is shown above the chart and read with the table.
  const table = (
    <Table className="data share-table">
      <caption className={chart ? "visually-hidden" : undefined}>{caption}</caption>
      <Head>
        <Tr>
          <Th scope="col">{first}</Th>
          <Th scope="col" className="num">
            {t("accounts.value")}
          </Th>
          <Th scope="col" className="num">
            {t("dashboard.share")}
          </Th>
        </Tr>
      </Head>
      <Body>
        {parts.map((part, i) => (
          <Tr key={part.key}>
            <Th scope="row">
              <span className={swatch(i)} aria-hidden="true" />
              {label(part)}
            </Th>
            <Td className="num">{formatMoney(part.value, currency, locale)}</Td>
            <Td className="num">{formatPercent(part.share, locale)}</Td>
          </Tr>
        ))}
      </Body>
    </Table>
  );
  if (!chart) return table;
  return (
    <div className="chart-stack">
      <p className="chart-caption" aria-hidden="true">
        {caption}
      </p>
      {chart}
      {table}
    </div>
  );
}

type AssetTableProps = { parts: AssetShare[]; currency: string; search: string };

/** The 10 largest securities; the others on request, never summed in the browser. */
function AssetTable({ parts, currency, search }: AssetTableProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [all, setAll] = useState(false);
  const firstHidden = useRef<HTMLTableCellElement>(null);
  const { shown, rest } = largest(parts);

  // "Altri" goes away with the click: the focus goes to the first security it showed.
  useEffect(() => {
    if (all) firstHidden.current?.focus();
  }, [all]);

  return (
    <Table className="data share-table asset-shares">
      <caption>{t("dashboard.byAsset")}</caption>
      <Head>
        <Tr>
          <Th scope="col">{t("holdings.asset")}</Th>
          <Th scope="col" className="num">
            {t("accounts.value")}
          </Th>
          <Th scope="col" className="num">
            {t("dashboard.share")}
          </Th>
        </Tr>
      </Head>
      <Body>
        {(all ? parts : shown).map((part, i) => (
          <Tr key={part.asset_id}>
            <Th
              scope="row"
              ref={i === shown.length ? firstHidden : undefined}
              tabIndex={i === shown.length ? -1 : undefined}
            >
              <Link to={{ pathname: `/holdings/${part.asset_id}`, search }}>{part.name}</Link>
            </Th>
            <Td className="num">{formatMoney(part.value, currency, locale)}</Td>
            <Td className="num">{formatPercent(part.share, locale)}</Td>
          </Tr>
        ))}
        {!all && rest.length > 0 && (
          <Tr>
            <Th scope="row" colSpan={3}>
              <button
                type="button"
                className="link-button"
                aria-expanded={false}
                onClick={() => setAll(true)}
              >
                {t("dashboard.others", { count: rest.length })}
              </button>
            </Th>
          </Tr>
        )}
      </Body>
    </Table>
  );
}

function BestWorst({ rows, search }: { rows: HoldingRow[]; search: string }) {
  const { t, i18n } = useTranslation();
  const { ranked, atCost } = bestWorst(rows, i18n.language);
  return (
    <>
      {ranked.length < 2 ? (
        <p>{t("dashboard.bestWorstNone")}</p>
      ) : (
        <ul className="ranked-list">
        {ranked.map((row) => {
          const pct = row.unrealized_pct as string;
          const tone = TONE[signOf(pct)];
          return (
            <li key={row.asset_id}>
              <span className="ranked-name">
                <Link
                  to={{ pathname: `/holdings/${row.asset_id}`, search }}
                  className="strong block"
                >
                  {row.name}
                </Link>
                <span className="muted small">
                  {t(`assetTypes.${row.asset_type}`)} · {row.quote_currency}
                </span>
              </span>
              <span className={`gain-pill ${tone}`}>
                {formatPercent(pct, i18n.language, { signed: true })}
              </span>
            </li>
          );
        })}
        </ul>
      )}
      {atCost > 0 && (
        <p className="muted small">{t("dashboard.bestWorstAtCost", { count: atCost })}</p>
      )}
    </>
  );
}

function Income({ breakdown }: { breakdown: Breakdown }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const money = (value: string) => formatMoney(value, breakdown.currency, locale);
  const total = breakdown.income_total;
  // The months are gross, as their caption says; the years and the total also net.
  const head = (first: string, net: boolean) => (
    <Head>
      <Tr>
        <Th scope="col">{first}</Th>
        <Th scope="col" className="num">
          {t("holding.gross")}
        </Th>
        {net && (
          <Th scope="col" className="num">
            {t("holding.net")}
          </Th>
        )}
      </Tr>
    </Head>
  );
  const months = breakdown.income_by_month;
  const bars = useCallback(
    (theme: ChartTheme, animation: boolean) =>
      monthBars(
        months.map((m) => ({ label: formatMonthShort(m.month, locale), value: m.gross })),
        theme,
        animation,
      ),
    [months, locale],
  );
  const drawn = months.some((m) => signOf(m.gross) !== 0);
  // No dividend or coupon ever: the months would all be zero. With an account left out its
  // income is unknown, so "none" is never said then.
  if (breakdown.income_by_year.length === 0) {
    if (breakdown.unavailable_currencies.length > 0) return null;
    return <p>{t("dashboard.incomeNone")}</p>;
  }
  return (
    <>
      {/* No bar to draw when no month of the twelve has income: the table alone, then. */}
      {drawn && (
        <>
          <p className="chart-caption" aria-hidden="true">
            {t("dashboard.incomeIntro")}
          </p>
          <DrawnChart build={bars} className="chart-months" />
        </>
      )}
      <Table className="data share-table">
        <caption className={drawn ? "visually-hidden" : undefined}>
          {t("dashboard.incomeIntro")}
        </caption>
        {head(t("dashboard.month"), false)}
        <Body>
          {months.map((m) => (
            <Tr key={m.month}>
              <Th scope="row">{formatMonth(m.month, locale)}</Th>
              <Td className="num">{money(m.gross)}</Td>
            </Tr>
          ))}
        </Body>
      </Table>
      <p className="small">
        {t("dashboard.incomeSince", { gross: money(total.gross), net: money(total.net) })}
      </p>
      <Table className="data share-table">
        <caption>{t("dashboard.incomeByYear")}</caption>
        {head(t("dashboard.year"), true)}
        <Body>
          {breakdown.income_by_year.map((y) => (
            <Tr key={y.year}>
              <Th scope="row">{y.year}</Th>
              <Td className="num">{money(y.gross)}</Td>
              <Td className="num">{money(y.net)}</Td>
            </Tr>
          ))}
        </Body>
      </Table>
    </>
  );
}

/** The accounts left out of a breakdown, said in each card that misses their figures (D-73). */
function LeftOut({ breakdown }: { breakdown: Breakdown }) {
  const { t } = useTranslation();
  const currencies = breakdown.unavailable_currencies;
  if (currencies.length === 0) return null;
  return (
    <p className="muted small">
      {t("holdings.leftOut", { currencies: currencies.join(", "), currency: breakdown.currency })}
    </p>
  );
}
