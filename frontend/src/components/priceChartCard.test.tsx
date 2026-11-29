import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { Account, Asset, PortfolioPositions, PriceHistory } from "../api/types";
import { dayOf } from "../historyChart";
import { PRICE_RANGE_KEY } from "../priceChart";
import { type Handler, stubFetch } from "../test/fetchStub";
import { portfolioRow, WORLD_ETF } from "../test/holdings";
import { DAYS, PLAIN, PRICE_HISTORY, priceHistoryRoutes } from "../test/priceHistory";
import { HEALTH, ME, renderApp } from "../test/renderApp";

// The price chart of a security's page (D-207) over a stubbed route; invented figures only.
const EUR: Account = {
  id: "00000000-0000-4000-8000-0000000000a1",
  name: "Conto titoli",
  provider: null,
  currency: "EUR",
  external_code: null,
  created_at: "2026-01-10T09:00:00Z",
  transaction_count: 4,
  currency_locked: true,
};
const ID = WORLD_ETF.asset_id;
const ASSET: Asset = {
  id: ID, isin: WORLD_ETF.isin, ticker: WORLD_ETF.ticker, name: WORLD_ETF.name, asset_type: "ETF",
  quote_currency: "EUR", quote_unit: "CURRENCY", shared: false, in_use: true,
  created_at: "2026-01-10T09:00:00Z",
}; // prettier-ignore
const ALL: PortfolioPositions = {
  currency: "EUR",
  day: "2026-10-24",
  partial: false,
  unavailable_currencies: [],
  stale_fx: [],
  positions: [portfolioRow(WORLD_ETF)],
};
const EMPTY = { body: { items: [], total: 0 } };

function page(history: Partial<PriceHistory> = {}, extra: Record<string, Handler> = {}) {
  return stubFetch({
    "GET /api/v1/me": { body: ME },
    "GET /api/health": HEALTH,
    "GET /api/v1/accounts": { body: [EUR] },
    "GET /api/v1/assets": { body: [ASSET] },
    "GET /api/v1/portfolio/positions?include_closed=true": { body: ALL },
    [`GET /api/v1/accounts/${EUR.id}/positions?include_closed=true`]: { body: [WORLD_ETF] },
    [`GET /api/v1/transactions?asset_id=${ID}&limit=50&offset=0`]: EMPTY,
    [`GET /api/v1/transactions?asset_id=${ID}&type=DIVIDEND&limit=50&offset=0`]: EMPTY,
    [`GET /api/v1/transactions?account_id=${EUR.id}&asset_id=${ID}&limit=50&offset=0`]: EMPTY,
    [`GET /api/v1/transactions?account_id=${EUR.id}&asset_id=${ID}&type=DIVIDEND&limit=50&offset=0`]: EMPTY,
    ...priceHistoryRoutes([ID], ["/portfolio", `/accounts/${EUR.id}`], history),
    ...extra,
  });
}

const card = () => screen.findByRole("region", { name: "Price and average cost" });
const readout = (region: HTMLElement) => region.querySelector(".history-readout") as HTMLElement;
const notes = (region: HTMLElement) =>
  Array.from(region.querySelectorAll(".history-notes li")).map((li) => li.textContent);
const option = (region: HTMLElement) =>
  JSON.parse(within(region).getByTestId("chart").dataset.option ?? "{}") as { series: unknown[] };
const point = (region: HTMLElement, day: string | null) =>
  fireEvent.change(within(region).getByTestId("chart-pointer"), {
    target: { value: day === null ? "" : String(dayOf(day)) },
  });

async function drawn() {
  const region = await card();
  await within(region).findByTestId("chart");
  return region;
}

async function openTables(region: HTMLElement) {
  const details = await waitFor(() => {
    const found = region.querySelector("details");
    if (!found) throw new Error("no table yet");
    return found;
  });
  details.open = true;
  fireEvent(details, new Event("toggle"));
  return within(region).findByRole("table", { name: "Trades in this period" });
}

describe("the price chart card (D-207)", () => {
  it("sits between the figures and the columns, with the dashboard's six ranges, All by default", async () => {
    const { calls } = page();
    renderApp(`/holdings/${ID}`);
    const region = await card();
    const group = within(region).getByRole("group", { name: "Period" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => r.parentElement?.textContent)).toEqual(["1M", "6M", "1Y", "3Y", "5Y", "All"]);
    expect(within(group).getByRole("radio", { name: "All" })).toBeChecked();
    expect(calls.map((c) => c.path)).toContain(`/api/v1/portfolio/assets/${ID}/history?range=MAX`);
    const figures = document.querySelector(".holding-cards") as HTMLElement;
    const columns = document.querySelector(".holding-columns") as HTMLElement;
    expect(figures.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(region.compareDocumentPosition(columns) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("asks the account in view, and remembers the range chosen apart from the dashboard's", async () => {
    const { calls } = page();
    renderApp(`/holdings/${ID}?account=${EUR.id}`);
    const region = await card();
    await waitFor(() =>
      expect(calls.map((c) => c.path)).toContain(`/api/v1/accounts/${EUR.id}/assets/${ID}/history?range=MAX`),
    );
    fireEvent.click(within(region).getByRole("radio", { name: "6M" }));
    await waitFor(() =>
      expect(calls.map((c) => c.path)).toContain(`/api/v1/accounts/${EUR.id}/assets/${ID}/history?range=6M`),
    );
    expect(window.localStorage.getItem(PRICE_RANGE_KEY)).toBe("6M");
    expect(window.localStorage.getItem("pt.historyRange")).toBeNull();
  });

  it("starts from the range remembered in this browser", async () => {
    window.localStorage.setItem(PRICE_RANGE_KEY, "1Y");
    const { calls } = page();
    renderApp(`/holdings/${ID}`);
    const region = await card();
    expect(within(region).getByRole("radio", { name: "1Y" })).toBeChecked();
    expect(calls.map((c) => c.path)).toContain(`/api/v1/portfolio/assets/${ID}/history?range=1Y`);
  });

  it("draws the chart hidden from readers, with its legend and the dashed key", async () => {
    page();
    renderApp(`/holdings/${ID}`);
    const region = await drawn();
    expect(within(region).getByTestId("chart")).toHaveAttribute("aria-hidden", "true");
    expect(option(region).series.length).toBeGreaterThan(4);
    const legend = region.querySelector(".history-legend") as HTMLElement;
    expect(legend).toHaveAttribute("aria-hidden", "true");
    expect(Array.from(legend.querySelectorAll("li")).map((li) => li.textContent)).toEqual([
      "Price", "Average cost", "Position value (EUR, right scale)", "Buy", "Sell", "Dividend", "Split",
      "Dashed: a manual or out-of-date price",
    ]); // prettier-ignore
  });
});

describe("the value of the position (D-209)", () => {
  it("is in the readout with the quantity, in the value's currency", async () => {
    page();
    renderApp(`/holdings/${ID}`);
    const region = await drawn();
    expect(readout(region)).toHaveTextContent("Position value €1,040.00 · 10 units");
    point(region, "2026-10-02");
    expect(readout(region)).toHaveTextContent("Position value €2,000.00 · 20 units");
  });

  it("names the value's currency in the legend and the amounts, never a hard-coded euro", async () => {
    page({ value_currency: "USD" });
    renderApp(`/holdings/${ID}`);
    const region = await drawn();
    expect(region.querySelector(".history-legend")).toHaveTextContent("Position value (USD, right scale)");
    expect(readout(region)).toHaveTextContent("Position value $1,040.00 · 10 units");
    expect(region).toHaveTextContent("Position value from Oct 1, 2026 to Oct 24, 2026: from $1,910.00 to $1,040.00.");
  });

  it("says a missing rate, marks a partial day and names the currency without a rate", async () => {
    const days = DAYS.map((d, i) =>
      i === DAYS.length - 1 ? { ...d, value: null, value_partial: true } : { ...d, value_partial: i === 1 },
    );
    page({ days, value_unavailable: ["CHF"] });
    renderApp(`/holdings/${ID}`);
    const region = await drawn();
    expect(readout(region)).toHaveTextContent("Position value no exchange rate · 10 units");
    point(region, "2026-10-02");
    expect(within(readout(region)).getByText("Partial")).toHaveClass("pill");
    expect(region).toHaveTextContent("The position value leaves out the parts in CHF: there is no exchange rate.");
    // The value summary needs the valuation day's value.
    expect(region).not.toHaveTextContent("Position value from");
  });

  it("has no value before the first purchase", async () => {
    const days = DAYS.map((d, i) => (i === DAYS.length - 1 ? d : { ...d, quantity: null, value: null }));
    page({ days });
    renderApp(`/holdings/${ID}`);
    const region = await drawn();
    expect(readout(region)).toHaveTextContent("Position value €1,040.00 · 10 units");
    point(region, "2026-10-02");
    expect(readout(region)).not.toHaveTextContent("Position value");
  });

  it("gives a reader the value at both ends and the lowest and highest price", async () => {
    page();
    renderApp(`/holdings/${ID}`);
    const region = await drawn();
    expect(region).toHaveTextContent("Position value from Oct 1, 2026 to Oct 24, 2026: from €1,910.00 to €1,040.00.");
    expect(region).toHaveTextContent("Lowest price €100.00 on Oct 2, 2026, highest €104.00 on Oct 20, 2026.");
  });
});

describe("the readout, by the source of the price (D-207)", () => {
  async function shownAt(day: string | null) {
    page();
    renderApp(`/holdings/${ID}`);
    const region = await drawn();
    point(region, day);
    return readout(region);
  }

  it("the valuation day by default: a manual price of an earlier day, inside a dashed stretch", async () => {
    page();
    renderApp(`/holdings/${ID}`);
    const region = await drawn();
    expect(readout(region).querySelector(".history-readout-main")).toHaveTextContent(
      "Oct 24, 2026 · no data on this day · in the totals: €104.00 (manual price of Oct 20, 2026)",
    );
    expect(readout(region)).toHaveTextContent("Average cost €95.50");
  });

  it("a close of the day", async () => {
    const shown = await shownAt("2026-10-02");
    expect(shown.querySelector(".history-readout-main")).toHaveTextContent("Oct 2, 2026 · Close €100.00");
  });

  it("the last close of an earlier day (a weekend): not 'no data on this day'", async () => {
    const shown = await shownAt("2026-10-03");
    expect(shown.querySelector(".history-readout-main")).toHaveTextContent(
      "Oct 3, 2026 · Last close €100.00 (of Oct 2, 2026)",
    );
    expect(shown).not.toHaveTextContent(/no data/);
  });

  it("a stale close: no data on this day, the last known price, out of date", async () => {
    const shown = await shownAt("2026-10-14");
    expect(shown.querySelector(".history-readout-main")).toHaveTextContent(
      "Oct 14, 2026 · no data on this day · in the totals: €101.25 (last known price, of Oct 5, 2026)",
    );
    expect(shown).toHaveTextContent("• out of date");
  });

  it("a manual price of the day, with that day's trade", async () => {
    const shown = await shownAt("2026-10-20");
    expect(shown.querySelector(".history-readout-main")).toHaveTextContent("Oct 20, 2026 · Manual price €104.00");
    expect(shown).toHaveTextContent("Split 2:1");
  });

  it("no price: valued at cost, with no average cost before anything is held", async () => {
    const shown = await shownAt("2026-10-01");
    expect(shown.querySelector(".history-readout-main")).toHaveTextContent(
      "Oct 1, 2026 · no price: in the totals the security is valued at cost",
    );
    expect(shown).not.toHaveTextContent("Average cost");
    expect(shown).toHaveTextContent("Buy");
  });

  it("follows the pointer to the nearest sample day and goes back to the last when it leaves", async () => {
    page();
    renderApp(`/holdings/${ID}`);
    const region = await drawn();
    point(region, "2026-10-09"); // between two sample days: the nearer one, Oct 5
    expect(readout(region)).toHaveTextContent("Oct 5, 2026 · Close €101.25");
    expect(readout(region)).toHaveTextContent("Sell");
    point(region, null);
    expect(readout(region)).toHaveTextContent("Oct 24, 2026");
  });
});

describe("the trades, in a box that scrolls (D-207, D-209)", () => {
  it("lists only the trades, behind its own toggle: no table of the sample days", async () => {
    page();
    renderApp(`/holdings/${ID}`);
    const region = await drawn();
    expect(within(region).getByText("Show the trades")).toBeInTheDocument();
    await openTables(region);
    expect(within(region).getAllByRole("table")).toHaveLength(1);
    expect(within(region).queryByRole("table", { name: /day by day/ })).toBeNull();
    expect(within(region).queryByText(/^• = /)).toBeNull();
  });

  it("puts the trades in a named region a keyboard can reach and scroll", async () => {
    page();
    renderApp(`/holdings/${ID}`);
    const region = await drawn();
    const table = await openTables(region);
    const box = within(region).getByRole("region", { name: "Trades in this period" });
    expect(box).toHaveClass("history-scroll");
    expect(box).toHaveAttribute("tabindex", "0");
    expect(box).toContainElement(table);
    expect(within(region).getByRole("heading", { level: 3, name: "Trades in this period" })).not.toBe(box);
  });

  it("says when the range has no trade, with no toggle", async () => {
    page({ markers: [] });
    renderApp(`/holdings/${ID}`);
    const region = await drawn();
    expect(within(region).getByText("No trades in this period.")).toBeInTheDocument();
    expect(region.querySelector("details")).toBeNull();
  });

  it("every trade drawn, with its price in today's units, the split's ratio and its note", async () => {
    page();
    renderApp(`/holdings/${ID}`);
    const region = await drawn();
    await openTables(region);
    const trades = within(region).getByRole("table", { name: "Trades in this period" });
    const rows = within(trades).getAllByRole("row").slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      "Oct 1, 2026BuyConto titoli€95.50",
      "Oct 5, 2026SellConto titoli€101.00",
      "Oct 15, 2026DividendConto titoli—",
      "Oct 20, 2026Split 2:1Conto titoli—",
    ]);
    expect(within(region).getByText("Prices in today's shares, after splits.")).toBeInTheDocument();
  });

  it("names no account with one account in view, and lists no trades table without trades", async () => {
    page({ markers: [PRICE_HISTORY.markers[0]] });
    renderApp(`/holdings/${ID}?account=${EUR.id}`);
    const region = await drawn();
    await openTables(region);
    const trades = within(region).getByRole("table", { name: "Trades in this period" });
    expect(within(trades).queryByRole("columnheader", { name: "Account" })).not.toBeInTheDocument();
    expect(within(region).queryByText("Prices in today's shares, after splits.")).not.toBeInTheDocument();
  });

  it("sums the period up when both ends have a price", async () => {
    page(PLAIN);
    renderApp(`/holdings/${ID}`);
    const region = await drawn();
    expect(region.querySelector(".history-summary")).toHaveTextContent(
      "From Oct 2, 2026 to Oct 5, 2026 the price in the totals went from €100.00 to €101.25.",
    );
    expect(notes(region)).toEqual([]);
    expect(region.querySelector(".history-legend")).not.toHaveTextContent("Dashed");
  });
});

describe("the notes, each from its own field (D-207)", () => {
  it("being updated, not downloaded again, the Q6 note, the average cost in another currency", async () => {
    page({ history_pending: true, history_unverified: 1, adjusted_suspect: true, pmc_unavailable: ["USD"],
           stale: [] }); // prettier-ignore
    renderApp(`/holdings/${ID}`);
    const region = await drawn();
    expect(notes(region)).toEqual([
      "The price history is being updated: past values may change at the next update.",
      "The history of 1 security was not downloaded again because its price source is off: before a split its past values may be wrong.",
      "On some days of your purchases or sales the source's prices are far from the prices paid: it may have adjusted them for a corporate action the app does not know (a spin-off, for example), or a split is missing. Past values of this security may be wrong.",
      "Average cost not shown: the security is quoted in EUR and the account is in USD.",
    ]);
    expect(region.querySelector(".history-legend")).not.toHaveTextContent("Average cost");
  });

  it("several account currencies: the plural of the average-cost note", async () => {
    page({ pmc_unavailable: ["CHF", "USD"], stale: [] });
    renderApp(`/holdings/${ID}`);
    const region = await drawn();
    expect(notes(region)).toEqual([
      "Average cost not shown: the security is quoted in EUR and some accounts in view are in CHF, USD.",
    ]);
  });

  it("a stale stretch, and the sampling of a weekly series", async () => {
    page({ step: "WEEK", first_day: "2026-10-04", stale: [{ start: "2026-10-12", end: "2026-10-14" }] });
    renderApp(`/holdings/${ID}`);
    const region = await drawn();
    expect(within(region).getByText("One point per week (the Sunday), from Oct 4, 2026.")).toBeInTheDocument();
    expect(notes(region)[0]).toMatch(/^From Oct 12, 2026 to Oct 14, 2026 some prices or rates were not up to date/);
  });

  it("no price in the range: valued at cost, a link to the manual prices; cost and trades drawn", async () => {
    page({ points: [], segments: [], days: DAYS.map((d) => ({ ...d, price: null, price_day: null, source: "NONE" as const })),
           stale: [] }); // prettier-ignore
    renderApp(`/holdings/${ID}?account=${EUR.id}`);
    const region = await drawn();
    expect(notes(region)).toEqual(["No price in this period: the security is valued at cost. Manual prices"]);
    expect(within(region).getByRole("link", { name: "Manual prices" })).toHaveAttribute(
      "href",
      `/holdings/${ID}/prices?account=${EUR.id}`,
    );
    const series = option(region).series as { step?: string; symbol?: string }[];
    expect(series.some((s) => s.step)).toBe(true);
    expect(series.some((s) => s.symbol === "triangle")).toBe(true);
  });

  it("one day: no chart, the one-day note, the readout and the trade of that day", async () => {
    const markers = [{ ...PRICE_HISTORY.markers[0], day: DAYS[1].day }];
    page({ days: [DAYS[1]], points: [PRICE_HISTORY.points[0]], segments: [], markers, stale: [] });
    renderApp(`/holdings/${ID}`);
    const region = await card();
    await waitFor(() => expect(readout(region)).toHaveTextContent("Oct 2, 2026 · Close €100.00"));
    expect(within(region).queryByTestId("chart")).not.toBeInTheDocument();
    expect(notes(region)).toEqual(["One more day is needed to draw the chart."]);
    const table = await openTables(region);
    expect(within(table).getAllByRole("row")).toHaveLength(2);
  });

  it("zero days: no chart, no table, no one-day note", async () => {
    page({ days: [], points: [], segments: [], markers: [], stale: [] });
    renderApp(`/holdings/${ID}`);
    const region = await card();
    await waitFor(() => expect(region).toHaveAttribute("aria-busy", "false"));
    expect(within(region).queryByTestId("chart")).not.toBeInTheDocument();
    expect(region.querySelector("details")).toBeNull();
    expect(notes(region)).toEqual([]);
  });
});

describe("the states (D-207)", () => {
  it("a failed answer stays in the card, said once, with Try again; the figures stay", async () => {
    let fail = true;
    page({}, {
      [`GET /api/v1/portfolio/assets/${ID}/history?range=MAX`]: () =>
        fail ? { status: 500, body: { code: "INTERNAL" } } : { body: PRICE_HISTORY },
    }); // prettier-ignore
    renderApp(`/holdings/${ID}`);
    const region = await card();
    const alert = await within(region).findByRole("alert");
    expect(within(region).getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("region", { name: "Position value" })).toHaveTextContent("€5,420.00");
    fail = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await within(region).findByTestId("chart");
    expect(within(region).queryByRole("alert")).toBeNull();
  });

  it("holds its room while the answer comes", async () => {
    page({}, {
      [`GET /api/v1/portfolio/assets/${ID}/history?range=MAX`]: () => new Promise(() => {}),
    });
    renderApp(`/holdings/${ID}`);
    const region = await card();
    expect(region).toHaveAttribute("aria-busy", "true");
    expect(region.querySelector(".history-chart-placeholder")).toBeInTheDocument();
  });

  it("speaks Italian with its own texts", async () => {
    page({}, { "GET /api/v1/me": { body: { ...ME, language: "it" } } });
    renderApp(`/holdings/${ID}`);
    const region = await screen.findByRole("region", { name: "Prezzo e prezzo medio di carico" });
    await within(region).findByTestId("chart");
    expect(within(region).getByRole("radio", { name: "Tutto" })).toBeChecked();
    expect(within(region).getAllByRole("radio").map((r) => r.parentElement?.textContent)).toEqual([
      "1M", "6M", "1A", "3A", "5A", "Tutto",
    ]); // prettier-ignore
    expect(readout(region).querySelector(".history-readout-main")).toHaveTextContent(
      "24 ott 2026 · nessun dato in questo giorno · nei totali: 104,00 € (prezzo a mano del 20 ott 2026)",
    );
    point(region, "2026-10-03");
    expect(readout(region).querySelector(".history-readout-main")).toHaveTextContent(
      "3 ott 2026 · Ultima chiusura 100,00 € (del 2 ott 2026)",
    );
    point(region, "2026-10-14");
    expect(readout(region).querySelector(".history-readout-main")).toHaveTextContent(
      "14 ott 2026 · nessun dato in questo giorno · nei totali: 101,25 € (ultimo prezzo noto, del 5 ott 2026)",
    );
    expect(within(region).getByText("Mostra le operazioni")).toBeInTheDocument();
    expect(region.querySelector(".history-legend")).toHaveTextContent(
      "Tratteggiato: prezzo a mano o non aggiornato",
    );
  });
});
