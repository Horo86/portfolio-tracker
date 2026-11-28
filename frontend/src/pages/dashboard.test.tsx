import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type {
  Account,
  AccountPosition,
  AccountSummary,
  Breakdown,
  PortfolioPositions,
  PortfolioSummary,
} from "../api/types";
import { type Handler, stubFetch as stubOnly } from "../test/fetchStub";
import { historyRoutes } from "../test/history";
import { portfolioRow, WORLD_ETF } from "../test/holdings";
import { HEALTH, ME, renderApp } from "../test/renderApp";
import { ZERO_FIGURES } from "../test/summary";

// Every view's history card (D-206) asks its range once the figures are there: answered here,
// so these tests see only what they are about (the card itself: historyCard.test.tsx).
const HISTORY_ROUTES = historyRoutes([
  "/portfolio",
  "/accounts/00000000-0000-4000-8000-0000000000a1",
  "/accounts/00000000-0000-4000-8000-0000000000a2",
]);
const stubFetch = (routes: Record<string, Handler>) => stubOnly({ ...HISTORY_ROUTES, ...routes });

// Invented accounts, securities and figures only; the figures need not add up, the page
// shows what the server computed.
const EUR: Account = {
  id: "00000000-0000-4000-8000-0000000000a1",
  name: "Conto titoli",
  provider: null,
  currency: "EUR",
  external_code: null,
  created_at: "2026-01-10T09:00:00Z",
  transaction_count: 6,
  currency_locked: true,
};
const USD: Account = {
  ...EUR,
  id: "00000000-0000-4000-8000-0000000000a2",
  name: "Conto estero",
  currency: "USD",
  transaction_count: 2,
};

const ROBOTICS: AccountPosition = {
  ...WORLD_ETF,
  asset_id: "00000000-0000-4000-8000-0000000000b2",
  name: "Esempio Robotica Inc.",
  isin: "ZZ0000000025",
  asset_type: "STOCK",
  quote_currency: "USD",
  unrealized_pct: "0.382",
};
const ENERGY: AccountPosition = {
  ...WORLD_ETF,
  asset_id: "00000000-0000-4000-8000-0000000000b3",
  name: "Esempio Energia ETF",
  unrealized_pct: "-0.094",
};

const SUMMARY: PortfolioSummary = {
  ...ZERO_FIGURES,
  day: "2026-10-24",
  total_value: "31482.60",
  securities_value: "30214.40",
  cash: "1268.20",
  invested_capital: "25640.00",
  valued_cost: "25640.00",
  unrealized: "4574.40",
  unrealized_pct: "0.17840874",
  realized_gross: "620.30",
  realized_taxes: "161.28",
  realized_net: "459.02",
  realized_pct_gross: "0.1513",
  realized_pct_net: "0.112",
  income_gross: "842.75",
  income_taxes: "174.23",
  income_net: "668.52",
  taxes: "335.51",
  gain_gross: "6037.45",
  gain_net: "5701.94",
  account_count: 2,
  unavailable_currencies: [],
  stale_fx: [],
};

const POSITIONS: PortfolioPositions = {
  currency: "EUR",
  day: "2026-10-24",
  partial: false,
  unavailable_currencies: [],
  stale_fx: [],
  positions: [portfolioRow(ENERGY), portfolioRow(WORLD_ETF), portfolioRow(ROBOTICS)],
};

const months = ["2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05"]
  .concat(["2026-06", "2026-07", "2026-08", "2026-09", "2026-10"])
  .map((month) => ({ month, gross: "0", taxes: "0", net: "0" }));
months[1] = { month: "2025-12", gross: "180.00", taxes: "46.80", net: "133.20" };
months[10] = { month: "2026-09", gross: "72.00", taxes: "18.72", net: "53.28" };

const BREAKDOWN: Breakdown = {
  currency: "EUR",
  day: "2026-10-24",
  partial: false,
  unavailable_currencies: [],
  by_type: [
    { key: "ETF", value: "18889.56", share: "0.6" },
    { key: "STOCK", value: "6328.00", share: "0.201" },
    { key: "BOND", value: "5005.74", share: "0.159" },
    { key: "CASH", value: "1259.30", share: "0.04" },
  ],
  by_currency: [
    { key: "EUR", value: "23360.10", share: "0.742" },
    { key: "USD", value: "6548.39", share: "0.208" },
    { key: "GBP", value: "1574.11", share: "0.05" },
  ],
  by_asset: [
    { asset_id: WORLD_ETF.asset_id, name: "Esempio Mondo ETF", value: "12000.00", share: "0.39628" },
    { asset_id: ROBOTICS.asset_id, name: "Esempio Robotica Inc.", value: "6328.00", share: "0.20897" },
  ],
  negative_cash: "0",
  income_by_month: months,
  income_by_year: [
    { year: 2025, gross: "590.75", taxes: "128.00", net: "462.75" },
    { year: 2026, gross: "252.00", taxes: "46.23", net: "205.77" },
  ],
  income_total: { gross: "842.75", taxes: "174.23", net: "668.52" },
};

const ACCOUNT_SUMMARY: AccountSummary = {
  ...SUMMARY,
  currency: "USD",
  total_value: "7100.00",
  account_id: USD.id,
  open_positions: 1,
  stale_fx: [],
  reporting: { currency: "EUR", total_value: "6548.39", stale_fx: null },
};

function dashboard(extra: Record<string, Handler> = {}, accounts = [EUR, USD]) {
  return stubFetch({
    "GET /api/v1/me": { body: ME },
    "GET /api/health": HEALTH,
    "GET /api/v1/accounts": { body: accounts },
    "GET /api/v1/portfolio/summary": { body: SUMMARY },
    "GET /api/v1/portfolio/positions?include_closed=true": { body: POSITIONS },
    "GET /api/v1/portfolio/breakdown": { body: BREAKDOWN },
    ...extra,
  });
}

const region = (name: string) => screen.getByRole("region", { name });
const cells = (row: HTMLElement) => within(row).getAllByRole("cell").map((c) => c.textContent);

describe("dashboard (mockup 01, D-153)", () => {
  it("greets the user and names the view, its currency and day", async () => {
    dashboard();
    renderApp("/");
    expect(
      await screen.findByRole("heading", { name: "Welcome Mario Esempio", level: 1 }),
    ).toBeInTheDocument();
    // The title is set by an effect, which may run after the heading is in the page.
    await waitFor(() => expect(document.title).toBe("Dashboard · Portfolio Tracker"));
    expect(
      await screen.findByText("View: all accounts (2) · values in EUR as of Oct 24, 2026"),
    ).toBeInTheDocument();
    // An account in another currency: converted at the latest rate (§9, UI help).
    expect(screen.getByText(/converted at the latest rate, past gains and income too/)).toBeInTheDocument();
  });

  it("shows the three cards and where the gain comes from", async () => {
    dashboard();
    renderApp("/");
    const total = await screen.findByRole("region", { name: "Total value" });
    expect(total).toHaveTextContent("€31,482.60");
    expect(total).toHaveTextContent("Securities €30,214.40 · Cash €1,268.20");
    expect(region("Invested capital")).toHaveTextContent("€25,640.00");
    expect(region("Invested capital")).toHaveTextContent("Cost basis of the open positions");
    expect(region("Net gain")).toHaveTextContent("+€5,701.94");
    expect(region("Net gain")).toHaveTextContent("Gross +€6,037.45 · taxes €335.51");

    const gains = region("Where the gain comes from");
    const row = (name: RegExp) => within(gains).getByRole("row", { name });
    expect(cells(row(/^Unrealized/))).toEqual(["+€4,574.40", "+€4,574.40"]);
    expect(row(/^Unrealized/)).toHaveTextContent("+17.84% on the cost basis");
    expect(cells(row(/^Realized/))).toEqual(["+€620.30", "+€459.02"]);
    expect(row(/^Realized/)).toHaveTextContent("gross +15.13% · net +11.20% on the cost sold");
    expect(cells(row(/^Dividends and coupons/))).toEqual(["+€842.75", "+€668.52"]);
    expect(row(/^Dividends and coupons/)).toHaveTextContent("in money only");
    expect(cells(row(/^Total gain/))).toEqual(["+€6,037.45", "+€5,701.94"]);
    expect(gains).toHaveTextContent(
      "Taxes withheld: €335.51 (€161.28 on sales, €174.23 on income).",
    );
  });

  it("shows the allocation by type, by currency and by security as tables", async () => {
    dashboard();
    renderApp("/");
    const byType = await screen.findByRole("table", { name: "By type" });
    expect(within(byType).getAllByRole("row").slice(1).map((r) => r.textContent)).toEqual([
      "ETF€18,889.5660.00%",
      "Stock€6,328.0020.10%",
      "Bond€5,005.7415.90%",
      "Cash€1,259.304.00%",
    ]);
    const byCurrency = screen.getByRole("table", { name: "By currency" });
    expect(within(byCurrency).getByRole("row", { name: /^USD/ })).toHaveTextContent("€6,548.3920.80%");
    const byAsset = screen.getByRole("table", { name: "By security" });
    expect(within(byAsset).getByRole("link", { name: "Esempio Mondo ETF" })).toHaveAttribute(
      "href",
      `/holdings/${WORLD_ETF.asset_id}`,
    );
    expect(within(byAsset).getByRole("row", { name: /^Esempio Robotica/ })).toHaveTextContent(
      "€6,328.0020.90%",
    );
    expect(screen.queryByText(/Negative cash/)).not.toBeInTheDocument();
  });

  it("lists the 10 largest securities and the others on request", async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      asset_id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`,
      name: `Esempio Titolo ${String(i + 1).padStart(2, "0")}`,
      value: `${1200 - i * 10}.00`,
      share: "0.08",
    }));
    dashboard({ "GET /api/v1/portfolio/breakdown": { body: { ...BREAKDOWN, by_asset: many } } });
    renderApp("/");
    const byAsset = await screen.findByRole("table", { name: "By security" });
    expect(within(byAsset).getAllByRole("link")).toHaveLength(10);
    expect(within(byAsset).queryByText("Esempio Titolo 11")).not.toBeInTheDocument();
    const others = within(byAsset).getByRole("button", { name: "Others (2)" });
    expect(others).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(others);
    expect(within(byAsset).getAllByRole("link")).toHaveLength(12);
    expect(within(byAsset).queryByRole("button")).not.toBeInTheDocument();
    // The button goes away: the focus moves to the first security it showed.
    expect(within(byAsset).getByRole("rowheader", { name: "Esempio Titolo 11" })).toHaveFocus();
  });

  it("ranks the best and worst securities by unrealized %", async () => {
    dashboard();
    renderApp("/");
    const best = await screen.findByRole("region", { name: "Best and worst securities" });
    expect(best).toHaveTextContent("Unrealized gain in % of the cost basis.");
    const items = within(best).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Esempio Robotica Inc.Stock · USD+38.20%",
      "Esempio Mondo ETFETF · EUR+8.35%",
      "Esempio Energia ETFETF · EUR-9.40%",
    ]);
    expect(within(items[0]).getByRole("link")).toHaveAttribute(
      "href",
      `/holdings/${ROBOTICS.asset_id}`,
    );
  });

  it("lists the dividends and coupons by month and by year", async () => {
    dashboard();
    renderApp("/");
    const income = await screen.findByRole("region", { name: "Dividends and coupons received" });
    expect(income).toHaveTextContent("Last 12 months, before withholding");
    const monthly = within(income).getByRole("table", { name: "Last 12 months, before withholding" });
    const rows = within(monthly).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(12);
    expect(within(monthly).getAllByRole("columnheader").map((c) => c.textContent)).toEqual([
      "Month",
      "Gross",
    ]);
    expect(rows[0]).toHaveTextContent(/^Nov 2025€0\.00$/);
    expect(rows[1]).toHaveTextContent(/^Dec 2025€180\.00$/);
    expect(rows[11]).toHaveTextContent(/^Oct 2026€0\.00$/);
    expect(income).toHaveTextContent("Since the start: €842.75 gross · €668.52 net");
    const yearly = within(income).getByRole("table", { name: "By year" });
    expect(within(yearly).getAllByRole("row").slice(1).map((r) => r.textContent)).toEqual([
      "2025€590.75€462.75",
      "2026€252.00€205.77",
    ]);
    expect(income).toHaveTextContent(
      "Only dividends and coupons received: total income also counts accrued interest and the taxes on bond purchases.",
    );
  });

  it("shows one account in its own currency, with its own routes", async () => {
    const positions = [{ ...ROBOTICS, fx_stale: null }];
    dashboard({
      [`GET /api/v1/accounts/${USD.id}/summary`]: { body: ACCOUNT_SUMMARY },
      [`GET /api/v1/accounts/${USD.id}/positions?include_closed=true`]: { body: positions },
      [`GET /api/v1/accounts/${USD.id}/breakdown`]: {
        body: { ...BREAKDOWN, currency: "USD", by_type: [{ key: "STOCK", value: "7100.00", share: "1" }] },
      },
    });
    renderApp(`/?account=${USD.id}`);
    expect(
      await screen.findByText("View: Conto estero · values in USD as of Oct 24, 2026"),
    ).toBeInTheDocument();
    expect(region("Total value")).toHaveTextContent("$7,100.00");
    const byType = await screen.findByRole("table", { name: "By type" });
    expect(within(byType).getByRole("row", { name: /^Stock/ })).toHaveTextContent("$7,100.00100.00%");
    expect(screen.queryByText(/converted at the latest rate/)).not.toBeInTheDocument();
  });
});

describe("dashboard banner (D-153 (6), Q-15)", () => {
  it("lists the securities whose price needs the user, each linking to its detail", async () => {
    const failing = portfolioRow({ ...ENERGY, price_status: "FAILING" });
    const stale = portfolioRow({ ...ROBOTICS, price_stale: true, price_date: "2026-10-10" });
    const pending = portfolioRow({ ...WORLD_ETF, price_status: "PENDING" });
    dashboard({
      "GET /api/v1/portfolio/positions?include_closed=true": {
        body: { ...POSITIONS, positions: [failing, pending, stale] },
      },
    });
    renderApp("/");
    const line = await screen.findByRole("link", { name: "Esempio Energia ETF: Update failed" });
    expect(line).toHaveAttribute("href", `/holdings/${ENERGY.asset_id}`);
    expect(
      screen.getByRole("link", {
        name: "Esempio Robotica Inc.: Price not updated since Oct 10, 2026 · next daily update",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("Automatic prices are being looked up for 1 security.")).toBeInTheDocument();
  });

  it("says each stale rate once per pair of currencies", async () => {
    const stale_fx = [
      { from_currency: "USD", to_currency: "EUR", rate_date: "2026-10-12" },
      { from_currency: "EUR", to_currency: "USD", rate_date: "2026-10-12" },
    ];
    dashboard({ "GET /api/v1/portfolio/summary": { body: { ...SUMMARY, stale_fx } } });
    renderApp("/");
    expect(
      await screen.findAllByText(
        "The USD/EUR exchange rate is from Oct 12, 2026: it has not been updated recently.",
      ),
    ).toHaveLength(1);
    expect(screen.queryByText(/The EUR\/USD exchange rate/)).not.toBeInTheDocument();
  });

  it("past 6 securities shows 5 and a link to the holdings", async () => {
    const rows = Array.from({ length: 8 }, (_, i) =>
      portfolioRow({
        ...ENERGY,
        asset_id: `00000000-0000-4000-8000-0000000002${String(i).padStart(2, "0")}`,
        name: `Esempio Fondo ${i + 1}`,
        price_status: "FAILING",
      }),
    );
    dashboard({
      "GET /api/v1/portfolio/positions?include_closed=true": { body: { ...POSITIONS, positions: rows } },
    });
    renderApp("/");
    expect(await screen.findByRole("link", { name: "Esempio Fondo 5: Update failed" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Esempio Fondo 6: Update failed" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "and 3 more securities: see Holdings" })).toHaveAttribute(
      "href",
      "/holdings",
    );
  });

  it("says the securities with no price source in one line, to the filtered list (D-175 (1))", async () => {
    const rows = Array.from({ length: 8 }, (_, i) =>
      portfolioRow({
        ...ENERGY,
        asset_id: `00000000-0000-4000-8000-0000000002${String(i).padStart(2, "0")}`,
        name: `Esempio Fondo ${i + 1}`,
        price_status: "NOT_AVAILABLE",
      }),
    );
    dashboard({
      "GET /api/v1/portfolio/positions?include_closed=true": { body: { ...POSITIONS, positions: rows } },
    });
    renderApp("/");
    expect(await screen.findByRole("link", { name: "No price source for 8 securities" })).toHaveAttribute(
      "href",
      "/holdings?source=none",
    );
    expect(screen.queryByRole("link", { name: /^Esempio Fondo \d: / })).not.toBeInTheDocument();
  });

  it("does not count a security without an ISIN in the no-source line", async () => {
    dashboard({
      "GET /api/v1/portfolio/positions?include_closed=true": {
        body: { ...POSITIONS, positions: [portfolioRow({ ...ENERGY, isin: null, price_status: "MANUAL" })] },
      },
    });
    renderApp("/");
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("link", { name: /^No price source/ })).toBeNull();
  });

  it("keeps the no-source line pointing to the filtered holdings list, not to the prices page", async () => {
    dashboard({
      "GET /api/v1/portfolio/positions?include_closed=true": {
        body: { ...POSITIONS, positions: [portfolioRow({ ...ENERGY, price_status: "NOT_AVAILABLE" })] },
      },
    });
    renderApp("/");
    expect(await screen.findByRole("link", { name: "No price source for 1 security" })).toHaveAttribute(
      "href",
      "/holdings?source=none",
    );
  });
});

describe("dashboard states (D-153)", () => {
  it("before the first account: the three steps and the way to create it (mockup 19)", async () => {
    stubFetch({
      "GET /api/v1/me": { body: ME },
      "GET /api/health": HEALTH,
      "GET /api/v1/accounts": { body: [] },
    });
    renderApp("/");
    expect(
      await screen.findByText(
        "The dashboard is empty because you have no account yet. Three steps and you are ready:",
      ),
    ).toBeInTheDocument();
    // The greeting stays the page's heading (D-153): the card has none of its own.
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Welcome Mario Esempio");
    expect(screen.getAllByRole("heading")).toHaveLength(1);
    const steps = within(screen.getByRole("list", { name: "Three steps" })).getAllByRole("listitem");
    expect(steps.map((s) => s.textContent)).toEqual([
      "Create an account (name and currency).",
      "Add the securities you already own, or import your broker's file.",
      "Look at the dashboard.",
    ]);
    expect(screen.getByRole("link", { name: "Create the first account" })).toHaveAttribute(
      "href",
      "/accounts",
    );
  });

  it("“Create the first account” opens the new account's dialog on Accounts", async () => {
    stubFetch({
      "GET /api/v1/me": { body: ME },
      "GET /api/health": HEALTH,
      "GET /api/v1/accounts": { body: [] },
      "GET /api/v1/currencies": { body: ["EUR", "USD"] },
    });
    renderApp("/");
    fireEvent.click(await screen.findByRole("link", { name: "Create the first account" }));
    expect(await screen.findByRole("dialog", { name: "New account" })).toBeInTheDocument();
  });

  it("an account with no transactions: the mockup's heading, buttons and order", async () => {
    stubFetch({
      "GET /api/v1/me": { body: ME },
      "GET /api/health": HEALTH,
      "GET /api/v1/accounts": { body: [{ ...EUR, transaction_count: 0 }, USD] },
    });
    renderApp(`/?account=${EUR.id}`);
    const heading = await screen.findByRole("heading", {
      name: "This account has no securities yet",
      level: 2,
    });
    const card = heading.closest("section")!;
    expect(card).toHaveTextContent("Choose how to start:");
    const search = `?account=${EUR.id}`;
    const links = within(card).getAllByRole("link");
    expect(links.map((l) => [l.textContent, l.getAttribute("href")])).toEqual([
      ["Add holdings I already own", `/holdings/existing${search}`],
      ["Import a file", `/import${search}`],
      ["Add a transaction", `/transactions/new${search}`],
    ]);
    expect(links[0]).toHaveClass("button-primary");
  });

  it("all accounts with no transactions: the heading speaks of the accounts", async () => {
    stubFetch({
      "GET /api/v1/me": { body: ME },
      "GET /api/health": HEALTH,
      "GET /api/v1/accounts": { body: [{ ...EUR, transaction_count: 0 }] },
    });
    renderApp("/");
    expect(
      await screen.findByRole("heading", { name: "Your accounts have no securities yet", level: 2 }),
    ).toBeInTheDocument();
  });

  it("partial: the pill on every card, the accounts left out and the allocation's note", async () => {
    dashboard({
      "GET /api/v1/portfolio/summary": {
        body: { ...SUMMARY, partial: true, unavailable_currencies: ["CHF"] },
      },
      "GET /api/v1/portfolio/breakdown": {
        body: { ...BREAKDOWN, partial: true, unavailable_currencies: ["CHF"] },
      },
    });
    renderApp("/");
    await screen.findByRole("region", { name: "Total value" });
    for (const card of ["Total value", "Invested capital", "Net gain"]) {
      expect(within(region(card)).getByText("Partial")).toBeInTheDocument();
    }
    expect(
      screen.getByText("Partial: an exchange rate is missing, so part of the value is left out."),
    ).toBeInTheDocument();
    const banner = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(banner).toContain("Accounts in CHF are left out: there is no exchange rate to EUR.");
    // Each card the accounts left out take figures from says so (D-64, D-73).
    const leftOut = "Accounts in CHF are left out: there is no exchange rate to EUR.";
    const allocation = region("How your money is spread");
    expect(await within(allocation).findByText(leftOut)).toBeInTheDocument();
    expect(within(allocation).queryByText(/Securities with no value/)).not.toBeInTheDocument();
    expect(within(region("Dividends and coupons received")).getByText(leftOut)).toBeInTheDocument();
    const total = within(region("Where the gain comes from")).getByRole("row", { name: /^Total gain/ });
    expect(within(total).getByText("Partial")).toBeInTheDocument();
  });

  it("partial for a security without a rate: no account left out, the cost stays whole", async () => {
    dashboard({
      "GET /api/v1/portfolio/summary": { body: { ...SUMMARY, partial: true } },
      "GET /api/v1/portfolio/breakdown": { body: { ...BREAKDOWN, partial: true } },
    });
    renderApp("/");
    await screen.findByRole("region", { name: "Total value" });
    expect(within(region("Total value")).getByText("Partial")).toBeInTheDocument();
    expect(within(region("Net gain")).getByText("Partial")).toBeInTheDocument();
    expect(within(region("Invested capital")).queryByText("Partial")).not.toBeInTheDocument();
    expect(
      await within(region("How your money is spread")).findByText(
        "Securities with no value are not counted: an exchange rate is missing.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/are left out: there is no exchange rate/)).not.toBeInTheDocument();
  });

  it("an account left out with all the income: never says there was none", async () => {
    dashboard({
      "GET /api/v1/portfolio/summary": {
        body: { ...SUMMARY, partial: true, unavailable_currencies: ["CHF"] },
      },
      "GET /api/v1/portfolio/breakdown": {
        body: {
          ...BREAKDOWN,
          partial: true,
          unavailable_currencies: ["CHF"],
          income_by_year: [],
          income_total: { gross: "0", taxes: "0", net: "0" },
        },
      },
    });
    renderApp("/");
    const income = await screen.findByRole("region", { name: "Dividends and coupons received" });
    expect(
      await within(income).findByText("Accounts in CHF are left out: there is no exchange rate to EUR."),
    ).toBeInTheDocument();
    expect(income).not.toHaveTextContent("No dividends or coupons yet.");
  });

  it("the account list fails: its error alone, no endless loading", async () => {
    stubFetch({
      "GET /api/v1/me": { body: ME },
      "GET /api/health": HEALTH,
      "GET /api/v1/accounts": { status: 500, body: { code: "INTERNAL_ERROR", detail: "x" } },
    });
    renderApp(`/?account=${USD.id}`);
    const heading = await screen.findByRole("heading", { name: "Something went wrong", level: 2 });
    const alert = heading.closest<HTMLElement>("[role=alert]")!;
    expect(alert).toHaveTextContent("The data could not be loaded.");
    expect(alert).toHaveTextContent("Code: INTERNAL_ERROR");
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
  });

  it("an account deleted elsewhere: the list is read again and the view falls back", async () => {
    let lists = 0;
    dashboard({
      "GET /api/v1/accounts": () => ({ body: lists++ === 0 ? [EUR, USD] : [EUR] }),
      [`GET /api/v1/accounts/${USD.id}/summary`]: {
        status: 404,
        body: { code: "NOT_FOUND", detail: "x" },
      },
      [`GET /api/v1/accounts/${USD.id}/positions?include_closed=true`]: {
        status: 404,
        body: { code: "NOT_FOUND", detail: "x" },
      },
      [`GET /api/v1/accounts/${USD.id}/breakdown`]: {
        status: 404,
        body: { code: "NOT_FOUND", detail: "x" },
      },
    });
    renderApp(`/?account=${USD.id}`);
    expect(
      await screen.findByText("View: all accounts (1) · values in EUR as of Oct 24, 2026"),
    ).toBeInTheDocument();
  });

  it("partial in one account: the invested capital stays whole", async () => {
    dashboard({
      [`GET /api/v1/accounts/${USD.id}/summary`]: { body: { ...ACCOUNT_SUMMARY, partial: true } },
      [`GET /api/v1/accounts/${USD.id}/positions?include_closed=true`]: { body: [] },
      [`GET /api/v1/accounts/${USD.id}/breakdown`]: { body: { ...BREAKDOWN, currency: "USD" } },
    });
    renderApp(`/?account=${USD.id}`);
    await screen.findByRole("region", { name: "Total value" });
    expect(within(region("Total value")).getByText("Partial")).toBeInTheDocument();
    expect(within(region("Net gain")).getByText("Partial")).toBeInTheDocument();
    expect(within(region("Invested capital")).queryByText("Partial")).not.toBeInTheDocument();
    expect(screen.queryByText(/are left out: there is no exchange rate/)).not.toBeInTheDocument();
  });

  it("market data off: said once; only stale prices by hand stay in the banner (D-145)", async () => {
    const failing = portfolioRow({ ...ENERGY, price_status: "FAILING" });
    const staleManual = portfolioRow({
      ...ROBOTICS,
      price_stale: true,
      price_date: "2026-10-10",
      price_source: "MANUAL",
    });
    dashboard({
      "GET /api/v1/me": { body: { ...ME, market_data: "OFF" } },
      "GET /api/v1/portfolio/positions?include_closed=true": {
        body: { ...POSITIONS, positions: [failing, staleManual] },
      },
    });
    renderApp("/");
    expect(
      await screen.findByText(
        "Automatic prices are off on this installation: prices are entered by hand.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Esempio Robotica Inc.: Price not updated since Oct 10, 2026" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Esempio Energia ETF:/ })).not.toBeInTheDocument();
  });

  it("while the totals load says so; if they fail, the page offers to try again", async () => {
    let fail = true;
    let release = () => {};
    const answered = new Promise<void>((resolve) => (release = resolve));
    dashboard({
      "GET /api/v1/portfolio/summary": async () => {
        await answered;
        return fail
          ? { status: 500, body: { code: "INTERNAL_ERROR", detail: "x" } }
          : { body: SUMMARY };
      },
    });
    renderApp("/");
    expect(await screen.findByText("Loading…")).toBeInTheDocument();
    release();
    const heading = await screen.findByRole("heading", { name: "Something went wrong", level: 2 });
    const alert = heading.closest<HTMLElement>("[role=alert]")!;
    expect(alert).toHaveTextContent("Code: INTERNAL_ERROR");
    expect(screen.queryByRole("region", { name: "Total value" })).not.toBeInTheDocument();
    fail = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("region", { name: "Total value" })).toHaveTextContent("€31,482.60");
  });

  it("a failed breakdown or positions answer stays in its cards; the totals stay", async () => {
    const error = { status: 500, body: { code: "INTERNAL_ERROR", detail: "x" } };
    dashboard({
      "GET /api/v1/portfolio/breakdown": error,
      "GET /api/v1/portfolio/positions?include_closed=true": error,
    });
    renderApp("/");
    expect(await screen.findByRole("region", { name: "Total value" })).toHaveTextContent("€31,482.60");
    for (const card of ["How your money is spread", "Dividends and coupons received", "Best and worst securities"]) {
      const alert = await within(region(card)).findByRole("alert");
      expect(alert).toHaveTextContent("Code: INTERNAL_ERROR");
      // Inside the card, under its level 2 heading.
      expect(within(alert).getByRole("heading", { name: "Something went wrong", level: 3 })).toBeInTheDocument();
    }
    expect(region("Where the gain comes from")).toHaveTextContent("+€5,701.94");
  });

  it("says when cash is negative, nothing ranks and nothing came in", async () => {
    const atCost = portfolioRow({ ...ENERGY, estimated_at_cost: true, unrealized_pct: "0" });
    dashboard({
      "GET /api/v1/portfolio/positions?include_closed=true": {
        body: { ...POSITIONS, positions: [atCost, portfolioRow(WORLD_ETF)] },
      },
      "GET /api/v1/portfolio/breakdown": {
        body: {
          ...BREAKDOWN,
          negative_cash: "-120.50",
          income_by_month: months.map((m) => ({ ...m, gross: "0", taxes: "0", net: "0" })),
          income_by_year: [],
          income_total: { gross: "0", taxes: "0", net: "0" },
        },
      },
    });
    renderApp("/");
    expect(
      await screen.findByText("Negative cash (-€120.50): not counted in the breakdown."),
    ).toBeInTheDocument();
    const best = region("Best and worst securities");
    expect(best).toHaveTextContent("At least two securities with a price are needed to compare them.");
    expect(best).toHaveTextContent("1 security valued at cost is left out.");
    const income = region("Dividends and coupons received");
    expect(income).toHaveTextContent("No dividends or coupons yet.");
    expect(within(income).queryByRole("table")).not.toBeInTheDocument();
    expect(income).toHaveTextContent(/total income also counts accrued interest/);
  });
});

describe("dashboard charts (D-153, PR B)", () => {
  // The chart itself is a stand-in in Vitest (test/setup.ts): it shows the option it got.
  const charts = (card: string) =>
    within(region(card))
      .queryAllByTestId("chart")
      .map((c) => JSON.parse(c.dataset.option as string));

  it("draws the type donut and the currency bar beside their tables, hidden from readers", async () => {
    dashboard();
    renderApp("/");
    await screen.findByRole("table", { name: "By type" });
    const [donut, bar] = await waitForCharts("How your money is spread", 2);
    expect(donut.series[0].data.map((d: { value: number }) => d.value)).toEqual([0.6, 0.201, 0.159, 0.04]);
    expect(bar.series.map((s: { data: number[] }) => s.data[0])).toEqual([0.742, 0.208, 0.05]);
    for (const chart of within(region("How your money is spread")).getAllByTestId("chart")) {
      expect(chart).toHaveAttribute("aria-hidden", "true");
    }
    // Each row of the tables carries the color of its part: the chart's legend.
    const byType = screen.getByRole("table", { name: "By type" });
    const swatches = [...byType.querySelectorAll("tbody .swatch")].map((s) => s.className);
    expect(swatches).toEqual(["swatch swatch-1", "swatch swatch-2", "swatch swatch-3", "swatch swatch-4"]);
    expect(byType.querySelector(".swatch")).toHaveAttribute("aria-hidden", "true");
  });

  it("draws the gross of the last 12 months as bars above their table", async () => {
    dashboard();
    renderApp("/");
    const [bars] = await waitForCharts("Dividends and coupons received", 1);
    expect(bars.xAxis.data).toEqual([
      "Nov", "Dec", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct",
    ]);
    expect(bars.series[0].data[1]).toBe(180);
    expect(bars.series[0].data[10]).toBe(72);
  });

  it("draws nothing where there is nothing to show", async () => {
    dashboard({
      "GET /api/v1/portfolio/breakdown": {
        body: {
          ...BREAKDOWN,
          by_type: [],
          by_currency: [],
          by_asset: [],
          income_by_year: [],
          income_total: { gross: "0", taxes: "0", net: "0" },
        },
      },
    });
    renderApp("/");
    await within(await screen.findByRole("region", { name: "Dividends and coupons received" })).findByText(
      "No dividends or coupons yet.",
    );
    expect(charts("How your money is spread")).toEqual([]);
    expect(charts("Dividends and coupons received")).toEqual([]);
  });

  it("draws no bars when no month of the twelve has income", async () => {
    dashboard({
      "GET /api/v1/portfolio/breakdown": { body: { ...BREAKDOWN, income_by_month: months.map((m) => ({ ...m, gross: "0", taxes: "0", net: "0" })) } },
    });
    renderApp("/");
    const income = await screen.findByRole("region", { name: "Dividends and coupons received" });
    const monthly = await within(income).findByRole("table", { name: "Last 12 months, before withholding" });
    expect(charts("Dividends and coupons received")).toEqual([]);
    expect(monthly.querySelector("caption")).not.toHaveClass("visually-hidden"); // shown once
    await waitForCharts("How your money is spread", 2);
  });

  async function waitForCharts(card: string, count: number) {
    await waitFor(() => expect(charts(card)).toHaveLength(count));
    return charts(card);
  }
});
