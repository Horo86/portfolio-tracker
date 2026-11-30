import { expect, type Page, test } from "./fixtures";

import { MARKET } from "../playwright.config";
import type { Account, AccountSummary, PortfolioSummary, ValueHistory } from "../src/api/types";
import { formatMoney } from "../src/format/decimal";
import { apiPost, DEMO, logIn } from "./helpers";
import { marketInvestor } from "./marketUsers";

// The dashboard's history card (D-206). On the development data (in Italian): its place, a
// range change, the table's last row against the figure cards, the keyboard path. On the fake
// market server: a long invented series (backend/tests/e2e_market_server.py) with a stale
// stretch, and a split two days old (the "being updated" note). The CSP guard of fixtures.ts
// watches every test.

const HISTORY_ISIN = "ZZ0000087203"; // fake_isin(8720): six years of invented closes, a hole

async function get<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(`/api/v1${path}`);
  expect(response.ok(), `GET ${path}: ${response.status()}`).toBe(true);
  return (await response.json()) as T;
}

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

async function openTable(card: ReturnType<Page["getByRole"]>, name: string) {
  await card.getByText(name, { exact: true }).click();
  return card.getByRole("table");
}

test.describe("the history card on the development data", () => {
  test("comes after the figures, draws its chart hidden from readers, changes range", async ({
    page,
  }) => {
    await logIn(page, DEMO);
    const card = page.getByRole("region", { name: "Andamento nel tempo" });
    await expect(card.locator(".history-chart svg")).toBeVisible();
    const chart = card.locator(".history-chart");
    await expect(chart).toHaveAttribute("aria-hidden", "true");
    await expect(chart.locator("a, [tabindex]")).toHaveCount(0);
    // After the three figure cards, before the columns (mockup 01).
    const order = await page.evaluate(() => {
      const of = (s: string) => document.querySelector(s)?.getBoundingClientRect().top ?? -1;
      return [of(".dashboard-cards"), of(".history-card"), of(".dashboard-columns")];
    });
    expect(order[0]).toBeLessThan(order[1]);
    expect(order[1]).toBeLessThan(order[2]);
    await expect(card.getByRole("radio", { name: "1A" })).toBeChecked();

    const asked = page.waitForResponse((r) => r.url().endsWith("/portfolio/history?range=5Y"));
    await card.getByRole("radio", { name: "5A" }).click();
    expect((await asked).ok()).toBe(true);
    await expect(card.getByRole("radio", { name: "5A" })).toBeChecked();
    await expect(card.locator(".history-chart svg")).toBeVisible();
    // Remembered in this browser.
    await page.reload();
    await expect(page.getByRole("radio", { name: "5A" })).toBeChecked();
    await page.getByRole("radio", { name: "1A" }).click();
  });

  test("the table's last row is the figure cards' securities and invested capital", async ({
    page,
  }) => {
    await logIn(page, DEMO);
    const money = (value: string, currency = "EUR") => formatMoney(value, currency, "it");
    const card = page.getByRole("region", { name: "Andamento nel tempo" });
    const summary = await get<PortfolioSummary>(page, "/portfolio/summary");
    // The card shows the invested capital drawn (valued_cost): the figure card's own unless a
    // part is left out, which the development data never is.
    expect(summary.partial).toBe(false);
    expect(summary.valued_cost).toBe(summary.invested_capital);
    const total = page.getByRole("region", { name: "Valore totale" });
    await expect(total).toContainText(`Titoli ${money(summary.securities_value)}`);
    let table = await openTable(card, "Mostra i dati in tabella");
    let last = table.getByRole("row").last();
    await expect(last.getByRole("cell").nth(0)).toHaveText(money(summary.securities_value));
    await expect(last.getByRole("cell").nth(1)).toHaveText(money(summary.invested_capital));

    // One account, in its own currency.
    const accounts = await get<Account[]>(page, "/accounts");
    const eur = accounts.find((a) => a.currency === "EUR") as Account;
    const one = await get<AccountSummary>(page, `/accounts/${eur.id}/summary`);
    expect(one.valued_cost).toBe(one.invested_capital);
    const history = await get<ValueHistory>(page, `/accounts/${eur.id}/history?range=1Y`);
    await page.getByLabel("Conto in vista").selectOption({ label: eur.name });
    await expect(page.getByText(`Vista: ${eur.name} · valori in EUR`)).toBeVisible();
    table = await openTable(card, "Mostra i dati in tabella");
    await expect(table.getByRole("row")).toHaveCount(history.points.length + 1);
    last = table.getByRole("row").last();
    await expect(last.getByRole("cell").nth(0)).toHaveText(money(one.securities_value));
    await expect(last.getByRole("cell").nth(1)).toHaveText(money(one.invested_capital));
    // The development data has manual prices only: the count note links to the filter.
    await expect(card.getByRole("link", { name: /valutat. con prezzi a mano o al costo/ })).toHaveAttribute(
      "href",
      `/holdings?account=${eur.id}&source=none`,
    );
  });

  test("the keyboard path: the ranges with the arrows, then the table", async ({ page }) => {
    await logIn(page, DEMO);
    const card = page.getByRole("region", { name: "Andamento nel tempo" });
    await expect(card.locator(".history-chart svg")).toBeVisible();
    await card.getByRole("radio", { name: "1A" }).focus();
    const asked = page.waitForResponse((r) => r.url().endsWith("/portfolio/history?range=3Y"));
    await page.keyboard.press("ArrowRight");
    await asked;
    await expect(card.getByRole("radio", { name: "3A" })).toBeChecked();
    await expect(card.getByRole("radio", { name: "3A" })).toBeFocused();
    const show = card.getByText("Mostra i dati in tabella", { exact: true });
    for (let i = 0; i < 6 && !(await show.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press("Tab");
    }
    await expect(show).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(card.getByRole("table")).toBeVisible();
    await card.getByRole("radio", { name: "3A" }).focus();
    await page.keyboard.press("ArrowLeft"); // back to 1A for the other tests
    await expect(card.getByRole("radio", { name: "1A" })).toBeChecked();
  });
});

test.describe("the history card on the fake market server", () => {
  test.use({ baseURL: MARKET });

  async function investor(page: Page, prefix: string) {
    const user = await marketInvestor(prefix);
    await logIn(page, user);
    const account = await apiPost<{ id: string }>(page, "/accounts", {
      name: "History account",
      currency: "EUR",
    });
    const asset = await apiPost<{ id: string }>(page, "/assets", {
      name: "Example Market History",
      asset_type: "ETF",
      isin: HISTORY_ISIN,
      quote_currency: "EUR",
      quote_unit: "CURRENCY",
    });
    await apiPost(page, "/transactions", {
      account_id: account.id, type: "BUY", trade_date: daysAgo(3 * 365), asset_id: asset.id,
      quantity: "10", unit_price: "50.00", gross_amount: "500.00", total_amount: "500.00",
      affects_cash: false,
    }); // prettier-ignore
    // The linking job stores the closes a moment after it chooses the listing.
    await expect
      .poll(async () => {
        const body = await get<{ positions: { asset_id: string; price: string | null }[] }>(
          page,
          "/portfolio/positions",
        );
        return body.positions.find((p) => p.asset_id === asset.id)?.price ?? null;
      }, { timeout: 20_000 })
      .not.toBeNull();
    return { account, asset };
  }

  test("a stale stretch: its note and its rows marked in the table", async ({ page }) => {
    await investor(page, "history-stale");
    await page.goto("/");
    const card = page.getByRole("region", { name: "Value over time" });
    await expect(card.locator(".history-chart svg")).toBeVisible();
    await expect(card.getByText(/^From .* some prices or rates were not up to date/)).toBeVisible();
    await expect(card.getByText(/securities valued with manual prices/)).toHaveCount(0);
    const table = await openTable(card, "Show the data in a table");
    await expect(
      table.getByRole("rowheader", { name: /prices or rates not up to date/ }).first(),
    ).toBeVisible();
    await expect(card.getByText("• = some prices or rates were not up to date that day.")).toBeVisible();
  });

  test("the table sits in a box of its own height that scrolls, its header in view (D-209)", async ({ page }) => {
    await investor(page, "history-scroll");
    await page.goto("/");
    const card = page.getByRole("region", { name: "Value over time" });
    await expect(card.getByRole("radio", { name: "1Y" })).toBeChecked();
    await openTable(card, "Show the data in a table"); // a year, every day: hundreds of rows
    const box = card.getByRole("region", { name: "Value of securities and invested capital" });
    await expect(box).toBeVisible();
    const [client, scroll] = await box.evaluate((el) => [el.clientHeight, el.scrollHeight]);
    expect(client).toBeLessThanOrEqual(320);
    expect(scroll).toBeGreaterThan(client * 10);
    // A keyboard reaches it and scrolls it; the header row stays at its top.
    await box.focus();
    await expect(box).toBeFocused();
    await page.keyboard.press("End");
    await expect.poll(() => box.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    const [header, top] = await box.evaluate((el) => [
      (el.querySelector("thead th") as HTMLElement).getBoundingClientRect().top,
      el.getBoundingClientRect().top,
    ]);
    expect(Math.abs(header - top)).toBeLessThanOrEqual(2);
    await expect(box.getByRole("row").last()).toBeInViewport();
  });

  test("a split two days old: the history is being updated", async ({ page }) => {
    const { account, asset } = await investor(page, "history-split");
    await apiPost(page, "/transactions", {
      account_id: account.id, type: "STOCK_SPLIT", trade_date: daysAgo(2), asset_id: asset.id,
      split_ratio: "2:1",
    }); // prettier-ignore
    await page.goto("/");
    const card = page.getByRole("region", { name: "Value over time" });
    await expect(
      card.getByText("The price history is being updated: past values may change at the next update."),
    ).toBeVisible();
    await expect(card.locator(".history-chart svg")).toBeVisible();
  });
});
