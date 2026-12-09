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
// The price chart of a security's page (D-207, `holdingHistoryShots`): on the demo copy a
// security priced only by hand (two manual prices: a dashed straight line, flat after the
// last); on the market server the normal series (solid, the hole dashed, the stale rows, the
// readout on a stale day), a third investor with a purchase, a sale and a dividend (the trades
// table), a security the fakes do not know (no price in the range) and one priced only by
// hand at two different prices (a sloped dashed line, flat after), the splits (both
// markers, the "being updated" note) and a fourth investor whose purchases are far from the
// source's closes (the Q6 note, on the euro long series: the fakes have no USD rates).
// D-209: the value of the position on its right axis in every price shot, the normal series
// at the six ranges' 1M, 3A and Tutto too, and a fifth investor with a monthly purchase plan
// over three years (a long list of trades in its box that scrolls, opened and scrolled to
// its end).
// The browsers ask for reduced motion (review-screenshots.mjs), so each chart is drawn at once
// in its final state; before each shot the line is checked to reach the last point, the
// valuation day, at the right end of the chart, and the run stops if it does not.
import { request } from "@playwright/test";

import { CSRF } from "./demo-server.mjs";

const HISTORY_ISIN = "ZZ0000087203"; // fake_isin(8720) of the launcher: the long series

/** A day `days` days ago; a weekday when `days` is given as `{ weekday: n }` (the long series
 * has closes on weekdays only, so a trade there can be compared with its close). */
const daysAgo = (days) => {
  const date = new Date(Date.now() - (days.weekday ?? days) * 86_400_000);
  while (days.weekday !== undefined && (date.getUTCDay() === 0 || date.getUTCDay() === 6)) {
    date.setUTCDate(date.getUTCDate() - 1);
  }
  return date.toISOString().slice(0, 10);
};

/** Gives a market investor the long series: an EUR account, the security and its
 * transactions, then waits until the linking job has stored its closes. `others`: more
 * securities of the same account, each `{ asset, transactions }`. Returns the ids. */
export async function seedHistoryInvestor(base, user, transactions, others = []) {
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
  const extra = [];
  for (const other of others) {
    const created = await post("/assets", other.asset);
    for (const [type, days, fields] of other.transactions) {
      await post("/transactions", {
        account_id: account.id, type, trade_date: daysAgo(days), asset_id: created.id, ...fields,
      }); // prettier-ignore
    }
    for (const [days, close] of other.prices ?? []) {
      const put = await api.put(`/api/v1/assets/${created.id}/prices`, { data: { day: daysAgo(days), close } });
      if (!put.ok()) throw new Error(`manual price: ${put.status()} ${await put.text()}`);
    }
    extra.push(created.id);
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
  return { account: account.id, asset: asset.id, others: extra };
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

const SELL = (quantity, price) => ({ ...BUY(quantity, price) });
const DIVIDEND = (amount) => ({ gross_amount: amount, total_amount: amount, affects_cash: false });

/** A purchase, a sale and a dividend within the year (every marker of the daily series), and a
 * security the fakes do not know (fake_isin(8722): no listing, no price in the range). */
export const TRADES = [
  ["BUY", 300, BUY("40", "60.00")],
  ["SELL", 120, SELL("15", "66.00")],
  ["DIVIDEND", 60, DIVIDEND("24.00")],
];
export const UNPRICED = [
  {
    asset: {
      name: "Esempio Senza Prezzo SpA", asset_type: "STOCK", isin: "ZZ0000087229",
      quote_currency: "EUR", quote_unit: "CURRENCY",
    }, // prettier-ignore
    transactions: [["BUY", 200, BUY("25", "18.00")]],
  },
  {
    // Priced only by hand, at two different prices: a dashed straight line, flat after.
    asset: {
      name: "Esempio Prezzi a Mano SpA", asset_type: "STOCK", isin: "ZZ0000087237",
      quote_currency: "EUR", quote_unit: "CURRENCY",
    }, // prettier-ignore
    transactions: [["BUY", 250, BUY("30", "21.00")]],
    prices: [[150, "22.40"], [30, "25.10"]],
  },
];

/** A monthly purchase plan over three years and a dividend a year: a long list of trades, in
 * its box that scrolls (D-209). */
export const PLAN = [
  ...Array.from({ length: 36 }, (_, i) => ["BUY", 20 + i * 30, BUY("2", "60.00")]),
  ...[1, 2, 3].map((year) => ["DIVIDEND", year * 365 - 100, DIVIDEND("12.00")]),
];

/** The long series' invented close on a day (history_close of e2e_market_server.py), 2 decimals. */
const closeOn = (day) => {
  const n = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse("2015-01-01T00:00:00Z")) / 86_400_000);
  return (30 + 0.01 * n + 4 * Math.sin(n / 120) + Math.sin(n / 13)).toFixed(2);
};
/** A trade on the weekday `days` ago at that day's close, so no "far from the close" note. */
const atClose = (make, days, quantity) => make(quantity, closeOn(daysAgo({ weekday: days })));

/** The README's security (readme-screenshots.mjs): four purchases over four years at the day's
 * close, a sale and a dividend a year; none in the hole or on the null day of the long series. */
export const README_STORY = [
  ["BUY", { weekday: 1450 }, atClose(BUY, 1450, "30")],
  ["BUY", { weekday: 1000 }, atClose(BUY, 1000, "25")],
  ["DIVIDEND", 900, DIVIDEND("21.00")],
  ["BUY", { weekday: 640 }, atClose(BUY, 640, "20")],
  ["DIVIDEND", 535, DIVIDEND("33.00")],
  ["SELL", { weekday: 400 }, atClose(SELL, 400, "20")],
  ["BUY", { weekday: 200 }, atClose(BUY, 200, "15")],
  ["DIVIDEND", 170, DIVIDEND("30.00")],
];

/** Two purchases at about twice and seven times the source's close on their days (the closes
 * are about 70): the Q6 note, "a split is missing". */
export const SUSPECT = [
  ["BUY", { weekday: 400 }, BUY("10", "150.00")],
  ["BUY", { weekday: 300 }, BUY("10", "500.00")],
];

/** Waits until every history line on the page reaches the right end of its chart (the last
 * point is the valuation day), else fails with the shot's name. */
export async function drawnToTheEnd(page, name) {
  const deadline = Date.now() + 3000;
  for (;;) {
    const gaps = await page.locator(".history-card:not(.price-card) .history-chart").evaluateAll((charts) =>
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

// --- the price chart of a security's page (D-207) -------------------------------------------

const PRICE_CARD = "Prezzo e prezzo medio di carico";
// The Italian label of each price range and the value the route takes.
const PRICE_RANGE = { "1M": "1M", "6M": "6M", "1A": "1Y", "3A": "3Y", "5A": "5Y", Tutto: "MAX" };

/** Waits until the price chart is drawn to its end: the price line reaches the x of its last
 * point (or the valuation day when the route sends the flat tail), and the hidden line of the
 * sample days, the axis's whole width, is there; with no price at all, the average cost
 * reaches the valuation day. `history`: the route's answer the chart was drawn from. */
export async function priceDrawnToTheEnd(page, history, name) {
  const toTime = (day) => Date.parse(`${day}T00:00:00Z`);
  const days = history.days.map((d) => toTime(d.day));
  const tail = history.segments.some((s) => s.flat);
  const lastPoint = history.points.at(-1);
  const end = !lastPoint ? null : tail ? toTime(history.valuation_day) : toTime(lastPoint.day);
  // The value of the position (D-209) reaches the valuation day when that day has a value.
  const value = history.days.at(-1)?.value != null;
  const expected = { first: days[0], last: days.at(-1), end, pmc: history.pmc_unavailable.length === 0, value };
  const deadline = Date.now() + 3000;
  for (;;) {
    const gap = await page.locator(".price-card .history-chart").evaluate((chart, want) => {
      const rects = (selector) =>
        [...chart.querySelectorAll(selector)]
          .filter((path) => (path.getAttribute("d") ?? "") !== "")
          .map((path) => path.getBoundingClientRect());
      const axis = rects("svg path[stroke-width='0']");
      if (axis.length === 0) return Infinity;
      const left = Math.min(...axis.map((r) => r.left));
      const right = Math.max(...axis.map((r) => r.right));
      const x = (time) => left + ((time - want.first) / (want.last - want.first || 1)) * (right - left);
      const line = rects("svg path[stroke-width='2.5']");
      const worth = rects("svg path[stroke-width='2']");
      const valueGap = !want.value ? 0 : worth.length === 0 ? Infinity : right - Math.max(...worth.map((r) => r.right));
      if (want.end !== null) {
        if (line.length === 0) return Infinity;
        return Math.max(x(want.end) - Math.max(...line.map((r) => r.right)), valueGap);
      }
      if (!want.pmc) return valueGap; // nothing but the trades and the value to draw
      const cost = rects("svg path[stroke-width='1.5']");
      return cost.length === 0 ? Infinity : Math.max(right - Math.max(...cost.map((r) => r.right)), valueGap);
    }, expected);
    if (gap <= 2) return;
    if (Date.now() > deadline) throw new Error(`${name}: the price or value line stops ${gap} px short`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Opens a security's page and waits for its price chart at the default range, since you
 * bought it; returns the route's answer. */
async function holding(page, assetId) {
  const answered = page.waitForResponse((r) => r.url().includes(`/assets/${assetId}/history?range=MAX`));
  await page.goto(`/holdings/${assetId}`);
  await page.getByRole("heading", { level: 1 }).waitFor();
  const history = await (await answered).json();
  await priceCard(page, history);
  return history;
}

async function priceCard(page, history) {
  const card = page.getByRole("region", { name: PRICE_CARD });
  await page.locator('.price-card[aria-busy="false"]').waitFor();
  await card.locator(".history-readout").waitFor();
  if (history.days.length >= 2) await card.locator(".history-chart svg").waitFor();
  await page.waitForLoadState("networkidle");
  return card;
}

/** Chooses a price range and waits for its own answer (the old chart stays until it comes). */
async function priceRange(page, label, history) {
  const card = page.getByRole("region", { name: PRICE_CARD });
  const radio = card.getByRole("radio", { name: label });
  if (await radio.isChecked()) return history;
  const answered = page.waitForResponse((r) => r.url().includes(`/history?range=${PRICE_RANGE[label]}`));
  await radio.click();
  const next = await (await answered).json();
  await priceCard(page, next);
  return next;
}

async function priceShot(page, history, name, shoot) {
  await priceDrawnToTheEnd(page, history, name);
  await shoot(page, name);
}

/** The card at the top of the window; its trades opened when asked (D-209), the box scrolled
 * to `row` or to its end. */
async function showCard(page, { table = false, row = null, end = false } = {}) {
  const card = page.getByRole("region", { name: PRICE_CARD });
  await card.evaluate((element) => element.scrollIntoView({ block: "start" }));
  if (table) {
    const details = card.locator("details");
    if ((await details.count()) === 0) return card; // no trade in the range: one line, no toggle
    if (!(await details.evaluate((element) => element.open))) {
      await card.getByText("Mostra le operazioni", { exact: true }).click();
    }
    await card.getByRole("table").first().waitFor();
    const box = card.getByRole("region", { name: "Operazioni nel periodo" });
    if (row) await card.getByRole("cell", { name: row }).first().evaluate((e) => e.scrollIntoView({ block: "center" }));
    else await details.evaluate((element) => element.scrollIntoView({ block: "start" }));
    if (end) await box.evaluate((element) => (element.scrollTop = element.scrollHeight));
  }
  return card;
}

/** The demo copy: a security priced only by hand, since you bought it and at 6M with the table. */
export async function demoPriceShots(page, tag, shoot) {
  const assets = await (await page.request.get("/api/v1/assets")).json();
  const world = assets.find((a) => a.name === "Esempio Azionario Mondo ETF");
  let history = await holding(page, world.id);
  await showCard(page);
  await priceShot(page, history, `${tag}-price-manual-max`, shoot);
  history = await priceRange(page, "6M", history);
  await showCard(page, { table: true });
  await priceShot(page, history, `${tag}-price-manual-6m-table`, shoot);
}

/** The normal series at Tutto, 1M and 3A (D-209), then at 1A: the hole dashed, the readout on
 * a stale day. */
export async function normalPriceShots(page, tag, shoot, touch, assetId) {
  let history = await holding(page, assetId);
  await showCard(page);
  await priceShot(page, history, `${tag}-price-normal-max`, shoot);
  for (const [label, name] of [["1M", "1m"], ["3A", "3y"]]) {
    history = await priceRange(page, label, history);
    await showCard(page);
    await priceShot(page, history, `${tag}-price-normal-${name}`, shoot);
  }
  history = await priceRange(page, "1A", history);
  const card = await showCard(page);
  await priceShot(page, history, `${tag}-price-normal-1y`, shoot);
  // The readout on the first stale day: its place on the axis from the route's own days.
  const stale = history.days.findIndex((d) => d.source === "STALE");
  const box = await card.locator(".history-chart").boundingBox();
  const axis = await card.locator(".history-chart svg path[stroke-width='0']").first().boundingBox();
  const share = (stale + 1) / history.days.length;
  const at = { x: axis.x + axis.width * share, y: box.y + box.height * 0.5 };
  if (touch) await page.touchscreen.tap(at.x, at.y);
  else await page.mouse.move(at.x, at.y);
  await page.waitForTimeout(200);
  await priceShot(page, history, `${tag}-price-normal-pointer`, shoot);
  if (!touch) await page.mouse.move(0, 0);
  await priceRange(page, "Tutto", history); // back to the default for the next session
}

/** A purchase, a sale and a dividend with the trades table; the security with no price. */
export async function tradesPriceShots(page, tag, shoot, assetId, unpricedId) {
  const history = await holding(page, assetId);
  await showCard(page);
  await priceShot(page, history, `${tag}-price-trades-max`, shoot);
  await showCard(page, { table: true, row: "Vendita" });
  await priceShot(page, history, `${tag}-price-trades-table`, shoot);
  const none = await holding(page, unpricedId);
  await showCard(page);
  await priceShot(page, none, `${tag}-price-no-price`, shoot);
}

/** A security priced only by hand at two different prices, with its table. */
export async function manualPriceShots(page, tag, shoot, assetId) {
  const history = await holding(page, assetId);
  await showCard(page);
  await priceShot(page, history, `${tag}-price-manual-two`, shoot);
  await showCard(page, { table: true });
  await priceShot(page, history, `${tag}-price-manual-two-table`, shoot);
}

/** A monthly plan over three years: the long list of trades in its box, opened, then scrolled
 * to its end with the header in view (D-209). */
export async function planPriceShots(page, tag, shoot, assetId) {
  const history = await holding(page, assetId);
  await showCard(page, { table: true });
  await priceShot(page, history, `${tag}-price-plan-trades`, shoot);
  await showCard(page, { table: true, end: true });
  await priceShot(page, history, `${tag}-price-plan-trades-end`, shoot);
}

/** The splits: both markers since you bought it, the recent one and its note at 1A. */
export async function splitPriceShots(page, tag, shoot, assetId) {
  let history = await holding(page, assetId);
  await showCard(page);
  await priceShot(page, history, `${tag}-price-split-max`, shoot);
  history = await priceRange(page, "1A", history);
  await showCard(page);
  await priceShot(page, history, `${tag}-price-split-1y`, shoot);
}

/** Purchases far from the source's closes: the Q6 note. */
export async function suspectPriceShots(page, tag, shoot, assetId) {
  const history = await holding(page, assetId);
  await showCard(page);
  await priceShot(page, history, `${tag}-price-suspect`, shoot);
}
