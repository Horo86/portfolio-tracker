import AxeBuilder from "@axe-core/playwright";
import { createHmac } from "node:crypto";
import { type APIRequestContext, expect, type Page, request } from "@playwright/test";

import { SEEDED } from "../playwright.config";

// The development data's users (backend/scripts/dev_data.py): public, invented credentials
// and names of a throwaway data directory.
export const ADMIN: User = {
  username: "admin",
  password: "dev-admin-password",
  first_name: "Ada",
  last_name: "Esempio",
};
export const DEMO: User = {
  username: "demo",
  password: "dev-demo-password",
  first_name: "Demo",
  last_name: "Esempio",
};
export const CSRF = { "X-Requested-With": "portfolio-tracker" };
export const PASSWORD = "e2e password 0001";
// The names every user made by `newUser` gets (letters only, as D-173 asks).
export const NEW_USER_NAMES = { first_name: "Prova", last_name: "Utente" };

export type User = { username: string; password: string; first_name: string; last_name: string };

let serial = 0;

async function apiAs(user: User): Promise<APIRequestContext> {
  const api = await request.newContext({ baseURL: SEEDED, extraHTTPHeaders: CSRF });
  const login = await api.post("/api/v1/auth/login", {
    data: { username: user.username, password: user.password },
  });
  expect(login.ok(), `login as ${user.username}`).toBe(true);
  return api;
}

/** Ends the API session, so it does not show among the user's sessions. */
async function done(api: APIRequestContext): Promise<void> {
  await api.post("/api/v1/auth/logout");
  await api.dispose();
}

/** A new user (an investor unless `role` says otherwise) created by the Administrator through
 * the API, a quick way to prepare a test. With `temporary`, its temporary password is returned
 * unchanged. */
export async function newUser(
  prefix: string,
  {
    temporary = false,
    language = "en",
    role = "INVESTOR",
    names = NEW_USER_NAMES,
    email = "",
  } = {},
): Promise<User> {
  const admin = await apiAs(ADMIN);
  const username = `${prefix}-${Date.now().toString(36)}${serial++}`;
  const created = await admin.post("/api/v1/admin/users", {
    data: {
      username,
      language,
      role,
      ...names,
      email: email || `${username}@example.org`,
      // A new administrator asks the acting one's password again (D-175); these servers run
      // without the 2FA obligation, so there is no code to give.
      ...(role === "ADMINISTRATOR" ? { password: ADMIN.password } : {}),
    },
  });
  expect(created.ok(), "create user").toBe(true);
  const { temporary_password } = (await created.json()) as { temporary_password: string };
  await done(admin);
  if (temporary) return { username, password: temporary_password, ...names };

  const user = await apiAs({ username, password: temporary_password, ...names });
  const changed = await user.post("/api/v1/me/password", {
    data: { current_password: temporary_password, new_password: PASSWORD },
  });
  expect(changed.ok(), "replace the temporary password").toBe(true);
  await done(user);
  return { username, password: PASSWORD, ...names };
}

/** The dashboard's heading: it greets this user by first and last name (D-153, D-173), in
 * either language (a user's own language wins after the login). */
export function dashboardHeading(user: Pick<User, "first_name" | "last_name">): RegExp {
  const name = `${user.first_name} ${user.last_name}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^(Welcome|Benvenuto) ${name}$`);
}

/** Logs in through the login page and waits for the dashboard. */
export async function logIn(page: Page, user: User): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Username").fill(user.username);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: dashboardHeading(user), level: 1 })).toBeVisible();
}

/** Logs out with the sidebar's button and waits for the login form: the session ends only
 * when the server has answered, and a navigation before that would cancel the logout
 * (CI run 40691641866). */
export async function logOut(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Log out", exact: true }).click();
  await expect(page.getByLabel("Username")).toBeVisible();
}

/** A write through the page's own session (cookies), e.g. to prepare data quickly. */
export async function apiPost<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(`/api/v1${path}`, { data, headers: CSRF });
  expect(response.ok(), `POST ${path}: ${response.status()}`).toBe(true);
  return (await response.json()) as T;
}

export async function apiPatch(page: Page, path: string, data: unknown): Promise<void> {
  const response = await page.request.patch(`/api/v1${path}`, { data, headers: CSRF });
  expect(response.ok(), `PATCH ${path}: ${response.status()}`).toBe(true);
}

/**
 * No WCAG 2.1 A/AA violation found by axe on the page as it is now, and no form inside another
 * one: not valid HTML, and there the browser submits the inner form natively, reloading the page.
 */
export async function expectAccessible(page: Page, what: string): Promise<void> {
  expect(await page.locator("form form").count(), `a form inside a form on ${what}`).toBe(0);
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const found = results.violations.map(
    (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
  expect(found, `axe on ${what}`).toEqual([]);
}

/** The page does not scroll sideways: nothing wider than the window (D-189, WCAG 1.4.10). */
export async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const widths = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth,
    window: document.documentElement.clientWidth,
  }));
  expect(widths.page, "the page scrolls sideways").toBeLessThanOrEqual(widths.window);
}

/** After scrolling to the bottom of the page, the compact shell's bar is wholly inside the
 * window and is what a tap at its centre reaches (D-189). */
export async function expectBarInView(page: Page): Promise<void> {
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const seen = await page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>(".bottom-nav");
    if (!bar) return "no bottom bar";
    const box = bar.getBoundingClientRect();
    const inside =
      box.left >= 0 &&
      box.top >= 0 &&
      box.right <= document.documentElement.clientWidth &&
      box.bottom <= window.innerHeight;
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    if (!inside) return `outside the window: ${box.left},${box.top},${box.right},${box.bottom}`;
    return bar.contains(hit) ? "in view" : "covered";
  });
  expect(seen, "the bottom bar after scrolling to the end").toBe("in view");
}

/** Every visible button, link, select and field inside `scope` is at least 44 by 44 px (D-189);
 * a link inside a sentence is exempt. */
export async function expectTouchTargets(page: Page, scope: string): Promise<void> {
  const small = await page.locator(scope).evaluateAll((roots) =>
    roots.flatMap((root) =>
      [...root.querySelectorAll<HTMLElement>("a[href], button, select, input, textarea, summary")]
        .filter((el) => el.offsetParent !== null && !el.closest("p"))
        .map((el) => ({ el, box: el.getBoundingClientRect() }))
        .filter(({ box }) => box.width < 44 || box.height < 44)
        .map(({ el, box }) => `${el.tagName} "${el.textContent?.trim()}" ${box.width}x${box.height}`),
    ),
  );
  expect(small, `touch targets under 44 px in ${scope}`).toEqual([]);
}

// --- Two-factor authentication (D-174) --------------------------------------------------

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_MS = 30_000;

function base32(text: string): Uint8Array {
  const bits = [...text.replace(/[\s=]/g, "").toUpperCase()]
    .map((ch) => {
      const value = BASE32.indexOf(ch);
      if (value < 0) throw new Error("not a base32 secret");
      return value.toString(2).padStart(5, "0");
    })
    .join("");
  const bytes = new Uint8Array(Math.floor(bits.length / 8));
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  return bytes;
}

/** The code of an authenticator app for `secret` (base32, spaces allowed) at a time step:
 * RFC 6238, SHA-1, 6 digits, 30-second steps, with Node's own HMAC (no dependency). */
export function totpAt(secret: string, step: number): string {
  const counter = new Uint8Array(8);
  let rest = step;
  for (let i = 7; i >= 0; i--) {
    counter[i] = rest % 256;
    rest = Math.floor(rest / 256);
  }
  const mac = createHmac("sha1", base32(secret)).update(counter).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const number =
    ((mac[offset] & 0x7f) << 24) |
    (mac[offset + 1] << 16) |
    (mac[offset + 2] << 8) |
    mac[offset + 3];
  return String(number % 1_000_000).padStart(6, "0");
}

const usedStep = new Map<string, number>();
/** Time the server surely needs, at most, from a code's computing to its check. */
const CHECK_MS = 10_000;

/**
 * A code the server accepts, never one of a step already used for this secret. The server takes
 * the previous, the current and the next step as of its own clock when the code arrives, and a
 * code works once (D-174 (3)), so successive codes use increasing steps. The previous step is
 * used only while more than 10 seconds of the current one remain: near its end the server's
 * check may come after the boundary, when the previous step is no longer accepted (the
 * enrolment failed so on 8 December 2026); there the first step is the current one, which still
 * works one step later. When the steps a secret may use now are spent, this waits for the next
 * step (at most 30 seconds; only for several codes of one secret within one step). Every TOTP
 * code of a test goes through `await nextCode()`.
 */
export async function nextCode(secret: string): Promise<string> {
  for (;;) {
    const ms = Date.now();
    const now = Math.floor(ms / STEP_MS);
    const left = (now + 1) * STEP_MS - ms;
    const earliest = left > CHECK_MS ? now - 1 : now;
    const step = Math.max(earliest, (usedStep.get(secret) ?? -Infinity) + 1);
    if (step <= now + 1) {
      usedStep.set(secret, step);
      return totpAt(secret, step);
    }
    console.log(`nextCode: waited ${((left + 50) / 1000).toFixed(1)} s for the next step`);
    await new Promise((resolve) => setTimeout(resolve, left + 50));
  }
}

/** Six digits the server refuses: no code of the steps it accepts now. */
export function wrongCode(secret: string): string {
  const now = Math.floor(Date.now() / STEP_MS);
  // The server's window now, or one step later (now - 1 .. now + 2), and the step after it.
  const valid = new Set([-1, 0, 1, 2, 3].map((d) => totpAt(secret, now + d)));
  for (let far = 100; ; far++) {
    const code = totpAt(secret, now + far);
    if (!valid.has(code)) return code;
  }
}
