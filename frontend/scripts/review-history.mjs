// The dashboard's history card for the review screenshots (D-206), used by
// review-screenshots.mjs (`--only=history` takes only these). Invented data only; no call
// leaves the machine. The maintainer judges the look on these images before the merge.
//
// On the demo copy (:8716, manual prices only, re-dated so each security has two; USD rates
// from two days ago): "Tutti i conti" (the chart starts with the first USD rate: the FX-start
// note), and "Conto titoli" at 1M and 5A with the table open (securities priced by hand: the
// count note). On the fake market server (:8717, backend/tests/e2e_market_server.py), two
// Italian investors hold the invented long series (fake_isin(8720), six years of closes with a
// hole of ten weekdays about three months ago): the first a normal series at 1M (a series that
// moves little, to judge the value axis from zero), 1A and 5A, its stale stretch (note and rows
// marked in the table) and the readout under the pointer; the second with a split two years
// ago (the line goes on across it) and one two days ago (the "being updated" note). Each at
// 1440x900, 820x1180 and 390x844, light Moderno and dark; the dashboard also at 844x390 dark.
// The browsers ask for reduced motion (review-screenshots.mjs), so each chart is drawn at once
// in its final state; before each shot the line is checked to reach the last point, the
// valuation day, at the right end of the chart, and the run stops if it does not.
import { request } from "@playwright/test";

import { CSRF } from "./demo-server.mjs";

const HISTORY_ISIN = "ZZ0000087203"; // fake_isin(8720) of the launcher: the long series

const daysAgo = (days) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

/** Gives a market investor the long series: an EUR account, the security and its
 * transactions, then waits until the linking job has stored its closes. */
export async function seedHistoryInvestor(base, user, transactions) {
  const api = await request.newContext({ baseURL: base, extraHTTPHeaders: CSRF });
  const login = await api.post("/api/v1/auth/login", { data: user });
  if (!login.ok()) throw new Error(`login of ${user.username} failed (${login.status()})`);
  const post = async (path, data) => {
    const response = await api.post(`/api/v1${path}`, { data });
    if (!response.ok()) throw new Error(`POST ${path}: ${response.status()} ${await response.text()}`);
    return response.json();
  };
  const account = await post("/accounts", { name: "Conto storico", currency: "EUR" });
  const asset = await post("/assets", {
    name: "Esempio Storico Mondo ETF", asset_type: "ETF", isin: HISTORY_ISIN,
    quote_currency: "EUR", quote_unit: "CURRENCY",
  }); // prettier-ignore
  for (const [type, days, fields] of transactions) {
    await post("/transactions", {
      account_id: account.id, type, trade_date: daysAgo(days), asset_id: asset.id, ...fields,
    }); // prettier-ignore
  }
  const deadline = Date.now() + 30_000;
  for (;;) {
    const body = await (await api.get("/api/v1/portfolio/positions")).json();
    if (body.positions.find((p) => p.asset_id === asset.id)?.price) break;
    if (Date.now() > deadline) throw new Error("the long series was not linked in time");
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  await api.post("/api/v1/auth/logout");
  await api.dispose();
  return account.id;
}

const BUY = (quantity, price) => ({
  quantity, unit_price: price, gross_amount: (Number(quantity) * Number(price)).toFixed(2),
  total_amount: (Number(quantity) * Number(price)).toFixed(2), affects_cash: false,
}); // prettier-ignore

/** The normal series: two purchases, the first more than five years ago. */
export const NORMAL = [
  ["BUY", 5 * 365 + 60, BUY("40", "45.00")],
  ["BUY", 2 * 365, BUY("30", "62.00")],
];

/** A split two years ago and one two days ago: the "being updated" note (D-205). */
export const SPLITS = [
  ["BUY", 4 * 365, BUY("40", "50.00")],
  ["STOCK_SPLIT", 2 * 365, { split_ratio: "2:1" }],
  ["STOCK_SPLIT", 2, { split_ratio: "2:1" }],
];

/** Waits until every history line on the page reaches the right end of its chart (the last
 * point is the valuation day), else fails with the shot's name. */
export async function drawnToTheEnd(page, name) {
  const deadline = Date.now() + 3000;
  for (;;) {
    const gaps = await page.locator(".history-chart").evaluateAll((charts) =>
      charts.map((chart) => {
        const line = chart.querySelector("svg path[stroke-width='2.5']");
        if (!line) return Infinity;
        return chart.getBoundingClientRect().right - line.getBoundingClientRect().right;
      }),
    );
    // The grid keeps 12 px on the right; a little more for the last label's room.
    if (gaps.every((gap) => gap <= 24)) return;
    if (Date.now() > deadline) throw new Error(`${name}: the line stops ${Math.max(...gaps)} px short`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** A shot of the history card's page, once its line is drawn to the end. */
async function shot(page, name, shoot) {
  await drawnToTheEnd(page, name);
  await shoot(page, name);
}

async function dashboard(page, search = "") {
  await page.goto(`/${search}`);
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.getByRole("region", { name: "Andamento nel tempo" }).waitFor();
  await page.locator('.history-card[aria-busy="false"]').waitFor();
  await page.waitForLoadState("networkidle");
}

// The Italian label of each range and the value the route takes.
const ROUTE_RANGE = { "1M": "1M", "6M": "6M", "1A": "1Y", "3A": "3Y", "5A": "5Y", Tutto: "MAX" };

/** Chooses a range and waits for its own answer: until it comes the card keeps the previous
 * range's chart (keepPreviousData), so a wait for "a chart" alone could end on the old one and
 * the new one would then be drawn during the shot. Then its chart (none for fewer than 2
 * points). */
async function range(page, name) {
  const card = page.getByRole("region", { name: "Andamento nel tempo" });
  const radio = card.getByRole("radio", { name });
  if (!(await radio.isChecked())) {
    const answered = page.waitForResponse((response) =>
      response.url().includes(`/history?range=${ROUTE_RANGE[name]}`),
    );
    await radio.click();
    await answered;
  }
  await page.locator('.history-card[aria-busy="false"]').waitFor();
  await card.locator(".history-readout").waitFor();
  if ((await card.locator(".history-chart-box").count()) > 0) {
    await card.locator(".history-chart svg").waitFor();
  }
  return card;
}

/** The card at the top of the window. */
async function top(card) {
  await card.evaluate((element) => element.scrollIntoView({ block: "start" }));
}

async function openTable(card) {
  const details = card.locator("details");
  if (!(await details.evaluate((element) => element.open))) {
    await card.getByText("Mostra i dati in tabella", { exact: true }).click();
  }
  await card.getByRole("table").waitFor();
}

/** The demo's views: all accounts (FX start), Conto titoli at 1M and 5A with the table. */
export async function demoHistoryShots(page, tag, shoot) {
  await dashboard(page);
  let card = await range(page, "1A");
  await shot(page, `${tag}-history-dashboard`, shoot);
  await top(card);
  await shot(page, `${tag}-history-demo-all-fx-start`, shoot);
  const accounts = await (await page.request.get("/api/v1/accounts")).json();
  const eur = accounts.find((a) => a.name === "Conto titoli");
  await dashboard(page, `?account=${eur.id}`);
  for (const [name, label] of [["1M", "1m"], ["5A", "5y"]]) {
    card = await range(page, name);
    await top(card);
    await shot(page, `${tag}-history-demo-${label}`, shoot);
    await openTable(card);
    await card.locator("details").evaluate((element) => element.scrollIntoView({ block: "start" }));
    await shot(page, `${tag}-history-demo-${label}-table`, shoot);
  }
  await range(page, "1A");
}

/** The long series: 1M, 1A (with the stale note) and 5A with the table, the readout under the
 * pointer, the stale rows. */
export async function normalHistoryShots(page, tag, shoot, touch) {
  await dashboard(page);
  for (const [name, label] of [["1M", "1m"], ["1A", "1y"], ["5A", "5y"]]) {
    const card = await range(page, name);
    await top(card);
    await shot(page, `${tag}-history-normal-${label}`, shoot);
  }
  // 5A: the table opened, its first rows, then the first row of the stale stretch.
  let card = page.getByRole("region", { name: "Andamento nel tempo" });
  await openTable(card);
  await card.locator("details").evaluate((element) => element.scrollIntoView({ block: "start" }));
  await shot(page, `${tag}-history-normal-5y-table`, shoot);
  await range(page, "1A");
  card = page.getByRole("region", { name: "Andamento nel tempo" });
  await openTable(card);
  const stale = card.getByRole("rowheader", { name: /non aggiornati/ }).first();
  await stale.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await shot(page, `${tag}-history-stale-rows`, shoot);
  // The readout under the pointer, a third of the way along the line.
  await top(card);
  const box = await card.locator(".history-chart").boundingBox();
  const at = { x: box.x + box.width * 0.33, y: box.y + box.height * 0.5 };
  if (touch) await page.touchscreen.tap(at.x, at.y);
  else await page.mouse.move(at.x, at.y);
  await page.waitForTimeout(200);
  await shot(page, `${tag}-history-pointer`, shoot);
  if (!touch) await page.mouse.move(0, 0);
}

/** The splits: the line across the old one, the note of the recent one. */
export async function splitHistoryShots(page, tag, shoot) {
  await dashboard(page);
  for (const [name, label] of [["1A", "1y"], ["5A", "5y"]]) {
    const card = await range(page, name);
    await top(card);
    await shot(page, `${tag}-history-split-pending-${label}`, shoot);
  }
  await range(page, "1A");
}
