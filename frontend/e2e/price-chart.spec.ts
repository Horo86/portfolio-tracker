import { expect, type Locator, type Page, test } from "./fixtures";

import { MARKET } from "../playwright.config";
import type { PriceHistory } from "../src/api/types";
import { formatDay } from "../src/format/date";
import { apiPost, DEMO, logIn } from "./helpers";
import { marketInvestor } from "./marketUsers";

// The price chart of a security's page (D-207). On the development data (in Italian): a
// security priced only by hand (a dashed line, the table), the keyboard path, a range change.
// On the fake market server: the long invented series (backend/tests/e2e_market_server.py)
// with a solid line, the hole of ten weekdays drawn dashed and a null day that breaks nothing,
// a split's marker, the "being updated" note and the Q6 note. The CSP guard of fixtures.ts
// watches every test.

const HISTORY_ISIN = "ZZ0000087203"; // fake_isin(8720): six years of invented closes, a hole
const NULL_DAY_DAYS = 40; // as the fake market server: a weekday with a null close

const iso = (date: Date) => date.toISOString().slice(0, 10);
const daysAgo = (days: number) => iso(new Date(Date.now() - days * 86_400_000));

/** A weekday about `days` days ago (the fake series has closes on weekdays only). */
function weekdayAgo(days: number): string {
  const date = new Date(Date.now() - days * 86_400_000);
  while (date.getUTCDay() === 0 || date.getUTCDay() === 6) date.setUTCDate(date.getUTCDate() - 1);
  return iso(date);
}

/** The weekday of the fake series sent with a null close, and the close before it. */
function nullDay(): { day: string; before: string } {
  const date = new Date(Date.now() - NULL_DAY_DAYS * 86_400_000);
  while (date.getUTCDay() === 0 || date.getUTCDay() === 6) date.setUTCDate(date.getUTCDate() + 1);
  const before = new Date(date);
  do before.setUTCDate(before.getUTCDate() - 1);
  while (before.getUTCDay() === 0 || before.getUTCDay() === 6);
  return { day: iso(date), before: iso(before) };
}

/** The drawn paths of the price line (an empty series leaves a path with no `d`), solid or
 * dashed; counted, not "visible": a flat stretch has no height. */
const drawnPaths = (card: Locator, dashed: boolean, width = "2.5") =>
  card
    .locator(`.history-chart svg path[stroke-width='${width}']`)
    .evaluateAll(
      (paths, wantDashed) =>
        paths.filter((p) => (p.getAttribute("d") ?? "") !== "" && p.hasAttribute("stroke-dasharray") === wantDashed)
          .length,
      dashed,
    );

/** Moves the mouse, or taps, a share of the way along the chart, scrolled into view first. */
async function pointAt(page: Page, card: Locator, share: number, tap = false) {
  const chart = card.locator(".history-chart");
  await chart.scrollIntoViewIfNeeded();
  const box = (await chart.boundingBox())!;
  const [x, y] = [box.x + box.width * share, box.y + box.height / 2];
  if (tap) await page.touchscreen.tap(x, y);
  else {
    await page.mouse.move(x, y);
    await page.mouse.move(x + 2, y);
  }
}

async function openTables(card: Locator, name: string) {
  await card.getByText(name, { exact: true }).click();
  return card.getByRole("table").first();
}

/** The source cell of a day's row in the first table. */
const sourceOf = (table: Locator, day: string) =>
  table.getByRole("row").filter({ has: table.page().getByRole("rowheader", { name: day, exact: true }) }).locator("td").nth(1);

test.describe("the price chart on the development data", () => {
  async function worldEtf(page: Page) {
    await logIn(page, DEMO);
    await page.goto("/holdings");
    await page.getByRole("link", { name: "Esempio Azionario Mondo ETF" }).click();
    const card = page.getByRole("region", { name: "Prezzo e prezzo medio di carico" });
    await expect(card.locator(".history-chart svg")).toBeVisible();
    return card;
  }

  test("a security priced only by hand: a dashed line, no solid one, the table's last row its price", async ({
    page,
  }) => {
    const card = await worldEtf(page);
    const chart = card.locator(".history-chart");
    await expect(chart).toHaveAttribute("aria-hidden", "true");
    await expect(chart.locator("a, [tabindex]")).toHaveCount(0);
    await expect.poll(() => drawnPaths(card, true)).toBeGreaterThan(0);
    expect(await drawnPaths(card, false)).toBe(0);
    // Between the figures and the columns (mockup 03).
    const order = await page.evaluate(() => {
      const of = (s: string) => document.querySelector(s)?.getBoundingClientRect().top ?? -1;
      return [of(".holding-cards"), of(".price-card"), of(".holding-columns")];
    });
    expect(order[0]).toBeLessThan(order[1]);
    expect(order[1]).toBeLessThan(order[2]);
    await expect(card.getByRole("radio", { name: "Da quando lo possiedi" })).toBeChecked();
    await expect(card.getByText("Tratteggiato: prezzo a mano o non aggiornato")).toBeVisible();
    // The readout says the valuation day inside the dashed stretch, by its manual price.
    await expect(card.locator(".history-readout-main")).toContainText("nessun dato in questo giorno · nei totali:");
    await expect(card.locator(".history-readout-main")).toContainText("(prezzo a mano del");

    const table = await openTables(card, "Mostra i dati in tabella");
    const last = table.locator("tbody tr").last();
    await expect(last.locator("td").nth(1)).toContainText("Prezzo a mano del");
    // The price the totals used on the valuation day is the price in the value card.
    const valueLine = await page.getByRole("region", { name: "Valore della posizione" }).locator("p.small").textContent();
    const shown = valueLine?.match(/× (.+?) ·/)?.[1];
    expect(shown).toBeTruthy();
    await expect(last.locator("td").first()).toHaveText(shown as string);
  });

  test("the keyboard path: the ranges with the arrows, then the tables; the chart never focused", async ({
    page,
  }) => {
    const card = await worldEtf(page);
    const since = card.getByRole("radio", { name: "Da quando lo possiedi" });
    await since.focus();
    const asked = page.waitForResponse((r) => r.url().includes("/history?range=1Y"));
    await page.keyboard.press("ArrowLeft");
    expect((await asked).ok()).toBe(true);
    await expect(card.getByRole("radio", { name: "1A" })).toBeChecked();
    await expect(card.getByRole("radio", { name: "1A" })).toBeFocused();
    await page.keyboard.press("Tab");
    const show = card.getByText("Mostra i dati in tabella", { exact: true });
    await expect(show).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(card.getByRole("table").first()).toBeVisible();
    // Back to the default for the other tests.
    await card.getByRole("radio", { name: "1A" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(since).toBeChecked();
  });

  test("a range change asks its own range and is remembered", async ({ page }) => {
    const card = await worldEtf(page);
    const asked = page.waitForResponse((r) => r.url().includes("/history?range=6M"));
    await card.getByRole("radio", { name: "6M" }).click();
    const response = await asked;
    expect(response.ok()).toBe(true);
    expect(((await response.json()) as PriceHistory).range).toBe("6M");
    await expect(card.locator(".history-chart svg")).toBeVisible();
    await page.reload();
    await expect(page.getByRole("radio", { name: "6M" })).toBeChecked();
    await page.getByRole("radio", { name: "Da quando lo possiedi" }).click();
  });
});

test.describe("the price chart on the fake market server", () => {
  test.use({ baseURL: MARKET });

  type Trade = [type: string, day: string, fields: Record<string, unknown>];

  /** A new investor with the long series in an EUR account and the given trades; waits for
   * the closes, then opens the security's page in English. */
  async function investor(page: Page, prefix: string, trades: Trade[]) {
    const user = await marketInvestor(prefix);
    await logIn(page, user);
    const account = await apiPost<{ id: string }>(page, "/accounts", { name: "Price account", currency: "EUR" });
    const asset = await apiPost<{ id: string }>(page, "/assets", {
      name: "Example Market History",
      asset_type: "ETF",
      isin: HISTORY_ISIN,
      quote_currency: "EUR",
      quote_unit: "CURRENCY",
    });
    for (const [type, trade_date, fields] of trades) {
      await apiPost(page, "/transactions", { account_id: account.id, type, trade_date, asset_id: asset.id, ...fields });
    }
    await expect
      .poll(async () => {
        const body = (await (await page.request.get("/api/v1/portfolio/positions")).json()) as {
          positions: { asset_id: string; price: string | null }[];
        };
        return body.positions.find((p) => p.asset_id === asset.id)?.price ?? null;
      }, { timeout: 20_000 })
      .not.toBeNull();
    await page.goto(`/holdings/${asset.id}`);
    const card = page.getByRole("region", { name: "Price and average cost" });
    await expect(card.locator(".history-chart svg")).toBeVisible();
    return card;
  }

  const buy = (price: string) => ({
    quantity: "10", unit_price: price, gross_amount: (10 * Number(price)).toFixed(2),
    total_amount: (10 * Number(price)).toFixed(2), affects_cash: false,
  }); // prettier-ignore

  test("the long series: a solid line, the hole dashed, a null day not broken", async ({ page }) => {
    const card = await investor(page, "price-long", [["BUY", daysAgo(3 * 365), buy("50.00")]]);
    const answered = page.waitForResponse((r) => r.url().includes("/history?range=1Y"));
    await card.getByRole("radio", { name: "1Y" }).click();
    const history = (await (await answered).json()) as PriceHistory;
    await expect.poll(() => drawnPaths(card, false)).toBeGreaterThan(0);
    expect(await drawnPaths(card, true)).toBeGreaterThan(0);
    // The route's own segments: the hole is the only dashed one; the null day is inside a
    // solid one, and a fresh last close has no tail.
    const dashed = history.segments.filter((s) => s.style === "DASHED");
    expect(dashed).toHaveLength(1);
    expect(history.segments.some((s) => s.flat)).toBe(false);
    const { day, before } = nullDay();
    expect(history.points.some((p) => p.day === day)).toBe(false);
    expect(history.segments.find((s) => s.start <= day && day <= s.end)?.style).toBe("SOLID");
    // The PMC line: thin and solid, in the second colour.
    expect(await drawnPaths(card, false, "1.5")).toBe(1);
    await expect(card.getByText(/^From .* some prices or rates were not up to date/)).toBeVisible();

    const table = await openTables(card, "Show the data in a table");
    await expect(table.getByRole("cell", { name: /^Last known price, of .*out of date$/ }).first()).toBeVisible();
    const nullRow = sourceOf(table, formatDay(day, "en"));
    await expect(nullRow).toHaveText(`Close of ${formatDay(before, "en")}`);
    await expect(table.getByRole("rowheader", { name: formatDay(before, "en"), exact: true })).toBeVisible();
    await expect(sourceOf(table, formatDay(before, "en"))).toHaveText("Close");
  });

  test("the readout follows the mouse and returns to the valuation day", async ({ page }) => {
    const card = await investor(page, "price-pointer", [["BUY", daysAgo(3 * 365), buy("50.00")]]);
    const readout = card.locator(".history-readout-main");
    const last = await readout.textContent();
    await pointAt(page, card, 0.4);
    await expect(readout).not.toHaveText(last as string);
    await page.mouse.move(0, 0);
    await expect(readout).toHaveText(last as string);
  });

  test("a split two days old: its marker in the trades table and the being-updated note", async ({ page }) => {
    const card = await investor(page, "price-split", [
      ["BUY", daysAgo(3 * 365), buy("50.00")],
      ["STOCK_SPLIT", daysAgo(2), { split_ratio: "2:1" }],
    ]);
    await expect(
      card.getByText("The price history is being updated: past values may change at the next update."),
    ).toBeVisible();
    await expect(card.locator(".history-legend")).toContainText("Split");
    await openTables(card, "Show the data in a table");
    const trades = card.getByRole("table", { name: "Trades in this period" });
    await expect(trades.getByRole("cell", { name: "Split 2:1" })).toBeVisible();
    await expect(card.getByText("Prices in today's shares, after splits.")).toBeVisible();
  });

  test("purchases far from the source's closes: the Q6 note", async ({ page }) => {
    const card = await investor(page, "price-suspect", [
      ["BUY", weekdayAgo(400), buy("500.00")],
      ["BUY", weekdayAgo(300), buy("500.00")],
    ]);
    await expect(card.getByText(/^On some days of your purchases or sales the source's prices are far/)).toBeVisible();
  });
});

test.describe("the price chart on a touch screen", () => {
  test.use({ baseURL: MARKET, hasTouch: true });

  test("a tap chooses a day for the readout", async ({ page }) => {
    const user = await marketInvestor("price-tap");
    await logIn(page, user);
    const account = await apiPost<{ id: string }>(page, "/accounts", { name: "Tap account", currency: "EUR" });
    const asset = await apiPost<{ id: string }>(page, "/assets", {
      name: "Example Market History", asset_type: "ETF", isin: HISTORY_ISIN, quote_currency: "EUR",
      quote_unit: "CURRENCY",
    }); // prettier-ignore
    await apiPost(page, "/transactions", {
      account_id: account.id, type: "BUY", trade_date: daysAgo(400), asset_id: asset.id,
      quantity: "10", unit_price: "50.00", gross_amount: "500.00", total_amount: "500.00",
      affects_cash: false,
    }); // prettier-ignore
    await expect
      .poll(async () => {
        const body = (await (await page.request.get("/api/v1/portfolio/positions")).json()) as {
          positions: { asset_id: string; price: string | null }[];
        };
        return body.positions.find((p) => p.asset_id === asset.id)?.price ?? null;
      }, { timeout: 20_000 })
      .not.toBeNull();
    await page.goto(`/holdings/${asset.id}`);
    const card = page.getByRole("region", { name: "Price and average cost" });
    await expect(card.locator(".history-chart svg")).toBeVisible();
    const readout = card.locator(".history-readout-main");
    const last = await readout.textContent();
    await pointAt(page, card, 0.3, true);
    await expect(readout).not.toHaveText(last as string);
  });
});
