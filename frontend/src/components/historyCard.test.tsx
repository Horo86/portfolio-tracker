import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { Account, ValueHistory } from "../api/types";
import { RANGE_KEY } from "../historyChart";
import { type Handler, stubFetch } from "../test/fetchStub";
import { HISTORY, historyRoutes, POINT } from "../test/history";
import { HEALTH, ME, renderApp } from "../test/renderApp";
import { emptyDashboard, ZERO_PORTFOLIO } from "../test/summary";

// The dashboard's history card (D-206) over a stubbed route; invented figures only.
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

function dashboard(history: Partial<ValueHistory> = {}, extra: Record<string, Handler> = {}) {
  return stubFetch({
    "GET /api/v1/me": { body: ME },
    "GET /api/health": HEALTH,
    "GET /api/v1/accounts": { body: [EUR] },
    ...emptyDashboard([EUR.id]),
    "GET /api/v1/portfolio/summary": { body: { ...ZERO_PORTFOLIO, account_count: 1 } },
    [`GET /api/v1/accounts/${EUR.id}/summary`]: {
      body: { ...ZERO_PORTFOLIO, account_id: EUR.id, open_positions: 1, reporting: null },
    },
    ...historyRoutes(["/portfolio", `/accounts/${EUR.id}`], history),
    ...extra,
  });
}

const card = () => screen.findByRole("region", { name: "Value over time" });
const readout = (region: HTMLElement) => region.querySelector(".history-readout") as HTMLElement;
const notes = (region: HTMLElement) =>
  Array.from(region.querySelectorAll(".history-notes li")).map((li) => li.textContent);

async function openTable(region: HTMLElement) {
  const details = await waitFor(() => {
    const found = region.querySelector("details");
    if (!found) throw new Error("no table yet");
    return found;
  });
  details.open = true;
  fireEvent(details, new Event("toggle"));
  return within(region).findByRole("table", { name: "Value of securities and invested capital" });
}

describe("the history card (D-206)", () => {
  it("comes after the figures with six ranges, 1Y by default, and asks the portfolio's", async () => {
    const { calls } = dashboard();
    renderApp("/");
    const region = await card();
    const group = within(region).getByRole("group", { name: "Period" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => r.parentElement?.textContent)).toEqual(["1M", "6M", "1Y", "3Y", "5Y", "All"]);
    expect(within(group).getByRole("radio", { name: "1Y" })).toBeChecked();
    expect(calls.map((c) => c.path)).toContain("/api/v1/portfolio/history?range=1Y");
    // After the three figure cards, before the columns.
    const cards = document.querySelector(".dashboard-cards") as HTMLElement;
    expect(cards.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("asks the account in view in its own currency, and remembers the range chosen", async () => {
    const { calls } = dashboard();
    renderApp(`/?account=${EUR.id}`);
    const region = await card();
    fireEvent.click(within(region).getByRole("radio", { name: "5Y" }));
    await waitFor(() =>
      expect(calls.map((c) => c.path)).toContain(`/api/v1/accounts/${EUR.id}/history?range=5Y`),
    );
    expect(window.localStorage.getItem(RANGE_KEY)).toBe("5Y");
  });

  it("starts from the range remembered in this browser", async () => {
    window.localStorage.setItem(RANGE_KEY, "MAX");
    const { calls } = dashboard();
    renderApp("/");
    const region = await card();
    expect(within(region).getByRole("radio", { name: "All" })).toBeChecked();
    expect(calls.map((c) => c.path)).toContain("/api/v1/portfolio/history?range=MAX");
  });

  it("writes the last point in the readout and follows the pointer, back on leaving", async () => {
    dashboard();
    renderApp("/");
    const region = await card();
    const shown = await within(region).findByText("Oct 24, 2026");
    expect(readout(region)).toContainElement(shown);
    expect(readout(region)).toHaveTextContent("Value of securities €30,214.40");
    expect(readout(region)).toHaveTextContent("Invested capital €25,640.00");
    expect(readout(region)).toHaveTextContent("Difference +€4,574.40");
    const pointer = await within(region).findByTestId("chart-pointer");
    fireEvent.change(pointer, { target: { value: "0" } });
    expect(readout(region)).toHaveTextContent("Oct 22, 2026 · Value of securities €29,000.00");
    expect(readout(region)).toHaveTextContent("Difference +€4,000.00");
    fireEvent.change(pointer, { target: { value: "" } });
    expect(readout(region)).toHaveTextContent("Oct 24, 2026");
  });

  it("draws the two lines, hidden from readers, and sums the period up in words", async () => {
    dashboard();
    renderApp("/");
    const region = await card();
    const chart = await within(region).findByTestId("chart");
    expect(chart).toHaveAttribute("aria-hidden", "true");
    const option = JSON.parse(chart.dataset.option as string);
    expect(option.series.map((s: { data: number[] }) => s.data.length)).toEqual([3, 3]);
    expect(region).toHaveTextContent(
      "From Oct 22, 2026 to Oct 24, 2026 the value of securities went from €29,000.00 to " +
        "€30,214.40 and the invested capital from €25,000.00 to €25,640.00.",
    );
  });

  it("shows every point in a table, the last one the valuation day, stale days marked", async () => {
    dashboard({
      points: [{ ...HISTORY.points[0], stale: true }, ...HISTORY.points.slice(1)],
      stale: [{ start: "2026-10-22", end: "2026-10-22" }],
    });
    renderApp("/");
    const region = await card();
    expect(within(region).queryByRole("table")).toBeNull(); // made only once opened
    const table = await openTable(region);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByRole("rowheader")).toHaveTextContent(
      "Oct 22, 2026 •prices or rates not up to date",
    );
    expect(within(rows[2]).getAllByRole("cell").map((c) => c.textContent)).toEqual([
      "€30,214.40",
      "€25,640.00",
      "+€4,574.40",
    ]);
    expect(table).toHaveClass("cards");
    expect(region).toHaveTextContent("• = some prices or rates were not up to date that day.");
  });

  it("says each note from its own field", async () => {
    dashboard({
      history_pending: true,
      history_unverified: 2,
      start_currency: "USD",
      first_day: "2026-10-22",
      unavailable_currencies: ["GBP"],
      stale: [{ start: "2026-07-01", end: "2026-07-10" }],
      estimated: ["00000000-0000-4000-8000-0000000000b1"],
    });
    renderApp(`/?account=${EUR.id}`);
    const region = await card();
    await within(region).findByText(/being updated/);
    expect(notes(region)).toEqual([
      "The price history is being updated: past values may change at the next update.",
      "The history of 2 securities was not downloaded again because their price source is off: before a split their past values may be wrong.",
      "The chart starts on Oct 22, 2026, the first day with an exchange rate for USD.",
      "Without the accounts in GBP: there is no exchange rate. The chart is partial.",
      "From Jul 1, 2026 to Jul 10, 2026 some prices or rates were not up to date (the app was off or the source did not answer): those days use the last value available, which the next update replaces.",
      "1 security valued with manual prices or at cost in this period",
    ]);
    const link = within(region).getByRole("link", { name: /valued with manual prices/ });
    expect(link).toHaveAttribute("href", `/holdings?account=${EUR.id}&source=none`);
  });

  it("a partial point: the invested capital drawn (valued_cost), so the three figures add up", async () => {
    // A security without a rate is left out of the value, and its cost out of valued_cost; the
    // summary's invested capital keeps it (D-64). Readout, sentence and table show valued_cost.
    const partial = {
      ...POINT,
      securities: "30214.40",
      invested_capital: "28640.00",
      valued_cost: "25640.00",
      unrealized: "4574.40",
      partial: true,
    };
    dashboard({ points: [HISTORY.points[0], partial], partial: true });
    renderApp("/");
    const region = await card();
    await within(region).findByText("Oct 24, 2026");
    expect(readout(region)).toHaveTextContent("Invested capital €25,640.00");
    expect(readout(region)).toHaveTextContent("Difference +€4,574.40");
    expect(readout(region)).toHaveTextContent("Partial");
    expect(readout(region)).not.toHaveTextContent("28,640.00");
    expect(region).toHaveTextContent("the invested capital from €25,000.00 to €25,640.00.");
    const table = await openTable(region);
    const last = within(table).getAllByRole("row").at(-1) as HTMLElement;
    expect(within(last).getAllByRole("cell").map((c) => c.textContent)).toEqual([
      "€30,214.40",
      "€25,640.00",
      "+€4,574.40",
    ]);
    expect(region).not.toHaveTextContent("28,640.00");
  });

  it("a stale stretch of one day says that day, not from and to the same day", async () => {
    dashboard({
      stale: [
        { start: "2026-08-30", end: "2026-08-30" },
        { start: "2026-07-01", end: "2026-07-10" },
      ],
    });
    renderApp("/");
    const region = await card();
    await within(region).findByText(/^On Aug 30, 2026 some prices or rates were not up to date/);
    expect(notes(region)).toEqual([
      "On Aug 30, 2026 some prices or rates were not up to date (the app was off or the source did not answer): that day uses the last value available, which the next update replaces.",
      "From Jul 1, 2026 to Jul 10, 2026 some prices or rates were not up to date (the app was off or the source did not answer): those days use the last value available, which the next update replaces.",
    ]);
  });

  it("says nothing more for a plain series, and the sampling for weeks and months", async () => {
    dashboard({ step: "WEEK", first_day: "2023-10-29" });
    renderApp("/");
    const region = await card();
    await within(region).findByText("One point per week (the Sunday), from Oct 29, 2023.");
    expect(region.querySelector(".history-notes")).toBeNull();
  });

  it("the month caption", async () => {
    dashboard({ step: "MONTH", first_day: "2021-10-31" });
    renderApp("/");
    const region = await card();
    await within(region).findByText("One point per month (its last day), from Oct 31, 2021.");
  });

  it("two or more points: a chart, a table and no one-day note", async () => {
    dashboard({ points: HISTORY.points.slice(0, 2) });
    renderApp("/");
    const region = await card();
    await within(region).findByTestId("chart");
    expect(within(region).getByText("Show the data in a table")).toBeInTheDocument();
    expect(region).not.toHaveTextContent("One more day is needed");
  });

  it("puts the table in a named box that scrolls, a keyboard can reach it (D-209)", async () => {
    dashboard({ points: HISTORY.points.slice(0, 2) });
    renderApp("/");
    const region = await card();
    const table = await openTable(region);
    const box = table.closest(".history-scroll") as HTMLElement;
    expect(box).toHaveAttribute("role", "region");
    expect(box).toHaveAttribute("tabindex", "0");
    expect(box).toHaveAccessibleName("Value of securities and invested capital");
  });

  it("one point: no chart, the one-day note, the readout and a table of one row", async () => {
    dashboard({ points: [POINT] });
    renderApp("/");
    const region = await card();
    await within(region).findByText("One more day is needed to draw the chart.");
    expect(within(region).queryByTestId("chart")).toBeNull();
    expect(readout(region)).toHaveTextContent("Oct 24, 2026 · Value of securities €30,214.40");
    const table = await openTable(region);
    expect(within(table).getAllByRole("row")).toHaveLength(2);
  });

  it("zero points: no chart, no table, no one-day note; the accounts left out are said", async () => {
    dashboard({ points: [], first_day: null, unavailable_currencies: ["USD"], partial: true });
    renderApp("/");
    const region = await card();
    await within(region).findByText(
      "Without the accounts in USD: there is no exchange rate. The chart is partial.",
    );
    expect(within(region).queryByTestId("chart")).toBeNull();
    expect(region.querySelector("details")).toBeNull();
    expect(region.querySelector(".history-readout")).toBeNull();
    expect(region).not.toHaveTextContent("One more day is needed");
  });

  it("zero points without a missing rate: nothing below the ranges", async () => {
    dashboard({ points: [], first_day: null });
    renderApp("/");
    const region = await card();
    await waitFor(() => expect(region).toHaveAttribute("aria-busy", "false"));
    expect(region.querySelector(".history-notes, details, .history-readout")).toBeNull();
    expect(within(region).queryByTestId("chart")).toBeNull();
  });

  it("a failed answer stays in the card, said once, with Riprova; the figures stay", async () => {
    let fail = true;
    dashboard(
      {},
      {
        "GET /api/v1/portfolio/history?range=1Y": () =>
          fail ? { status: 500, body: { code: "INTERNAL" } } : { body: HISTORY },
      },
    );
    renderApp("/");
    const region = await card();
    const alert = await within(region).findByRole("alert");
    expect(within(region).getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("region", { name: "Total value" })).toBeInTheDocument();
    fail = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await within(region).findByText("Oct 24, 2026");
    expect(within(region).queryByRole("alert")).toBeNull();
  });

  it("speaks Italian with its own texts", async () => {
    dashboard(
      {
        step: "WEEK",
        first_day: "2023-10-29",
        estimated: ["a", "b"],
        stale: [{ start: "2026-08-30", end: "2026-08-30" }],
      },
      { "GET /api/v1/me": { body: { ...ME, language: "it" } } },
    );
    renderApp("/");
    const region = await screen.findByRole("region", { name: "Andamento nel tempo" });
    const group = within(region).getByRole("group", { name: "Periodo" });
    expect(within(group).getAllByRole("radio").map((r) => r.parentElement?.textContent)).toEqual([
      "1M", "6M", "1A", "3A", "5A", "Tutto",
    ]); // prettier-ignore
    await within(region).findByText("Un punto per settimana (la domenica), dal 29 ott 2023.");
    expect(region).toHaveTextContent("2 titoli valutati con prezzi a mano o al costo in questo periodo");
    expect(within(region).getByText("Mostra i dati in tabella")).toBeInTheDocument();
    expect(region).toHaveTextContent(
      "Il 30 ago 2026 alcuni prezzi o cambi non erano aggiornati (app spenta o fonte che non " +
        "rispondeva): quel giorno usa l'ultimo valore disponibile, che il prossimo aggiornamento " +
        "sostituisce.",
    );
  });
});
