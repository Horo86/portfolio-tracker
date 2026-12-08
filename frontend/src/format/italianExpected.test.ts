import { describe, expect, it } from "vitest";

import { italian, shownIt } from "../../e2e/italian";

// The end-to-end tests' expected Italian dates (D-208): the helper they use, on the two days the
// app elides and on days it leaves alone. The expectations are written by hand.
describe("italian() of the end-to-end tests", () => {
  it.each([
    ["2026-12-08", "Prezzo del", "Prezzo dell'8 dic 2026 salvato."],
    ["2026-12-11", "Prezzo del", "Prezzo dell'11 dic 2026 salvato."],
    ["2026-09-08", "Prezzo del", "Prezzo dell'8 set 2026 salvato."],
    ["2026-11-11", "Prezzo del", "Prezzo dell'11 nov 2026 salvato."],
    ["2026-12-01", "Prezzo del", "Prezzo del 1 dic 2026 salvato."],
    ["2026-12-18", "Prezzo del", "Prezzo del 18 dic 2026 salvato."],
    ["2026-12-28", "Prezzo del", "Prezzo del 28 dic 2026 salvato."],
  ])("%s after %s", (day, words, expected) => {
    expect(italian(`${words} ${shownIt(day)} salvato.`)).toBe(expected);
  });

  it.each([
    [`Elimina il prezzo del ${shownIt("2026-12-08")}`, "Elimina il prezzo dell'8 dic 2026"],
    [`valori in EUR al ${shownIt("2027-01-11")}`, "valori in EUR all'11 gen 2027"],
    [`reimpostata dall'amministratore il ${shownIt("2026-12-08")}.`, "reimpostata dall'amministratore l'8 dic 2026."],
    [`Dal ${shownIt("2026-12-08")}`, "Dall'8 dic 2026"],
    [`nel ${shownIt("2026-12-11")}`, "nell'11 dic 2026"],
    [`sul ${shownIt("2026-12-11")}`, "sull'11 dic 2026"],
    [`il ${shownIt("2026-12-18")}`, "il 18 dic 2026"],
    ["al 80 set", "al 80 set"],
    ["il 8%", "il 8%"],
  ])("%s", (text, expected) => {
    expect(italian(text)).toBe(expected);
  });
});

// --- The guard: no end-to-end test writes such a text by hand --------------------------------

const PREPOSITION = "(?:il|Il|del|Del|al|Al|dal|Dal|nel|Nel|sul|Sul)";
// "del ${shown(TODAY)}", "il ${day}": an interpolation that is a date (a date helper, or a name
// that says day or date).
const BEFORE_INTERPOLATION = new RegExp(`\\b(${PREPOSITION})\\s+\\$\\{([^}]*)\\}`, "g");
const DATE_EXPRESSION = /shown|formatDay|TODAY|TOMORROW|\bday\b|Day\b|[dD]ate\b/;
// "del " + shown(day)
const BEFORE_CONCATENATION = new RegExp(`\\b(${PREPOSITION})\\s+["'\`]\\s*\\+\\s*(?:shown|shownIt|formatDay)\\(`, "g");

/** The lines of a source with an expected Italian date after a preposition not wrapped in
 * italian(): `file:line` and the line. A call to italian( on the line or the line before it (a
 * call over two lines) wraps it; comments are skipped. */
function unwrappedDates(file: string, text: string): string[] {
  const lines = text.split("\n");
  const found: string[] = [];
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return;
    if (line.includes("italian(") || (lines[index - 1] ?? "").trimEnd().endsWith("italian(")) return;
    const dated = [...line.matchAll(BEFORE_INTERPOLATION)].some((m) => DATE_EXPRESSION.test(m[2]));
    if (dated || BEFORE_CONCATENATION.test(line)) found.push(`${file}:${index + 1}: ${trimmed}`);
    BEFORE_CONCATENATION.lastIndex = 0;
  });
  return found;
}

const E2E = import.meta.glob<string>(["../../e2e/*.ts"], { query: "?raw", import: "default", eager: true });

describe("the end-to-end tests write no Italian date after a preposition by hand (D-208)", () => {
  it("finds such a text, and lets the wrapped ones and the other words through", () => {
    expect(unwrappedDates("x.ts", "expect(`Prezzo del ${shown(TODAY)} salvato.`)")).toHaveLength(1);
    expect(unwrappedDates("x.ts", "getByRole('button', { name: `Elimina il prezzo del ${day}` })")).toHaveLength(1);
    expect(unwrappedDates("x.ts", 'getByText("valori al " + shown(TODAY))')).toHaveLength(1);
    expect(unwrappedDates("x.ts", "expect(italian(`Prezzo del ${shown(TODAY)} salvato.`))")).toEqual([]);
    expect(unwrappedDates("x.ts", "await f(\n  italian(\n    `Prezzo del ${day}`")).toEqual([]);
    expect(unwrappedDates("x.ts", "`il ${count} titoli`, `total ${date}`, `Price of ${day}`")).toEqual([]);
    expect(unwrappedDates("x.ts", "// del ${day} in a comment")).toEqual([]);
  });

  it("scans every file of e2e/", () => {
    expect(Object.keys(E2E).length).toBeGreaterThan(30);
    const found = Object.entries(E2E).flatMap(([path, text]) => unwrappedDates(path.replace("../../", ""), text));
    expect(
      found,
      "Wrap each expected Italian text with a date after a preposition in italian() from " +
        "e2e/italian.ts: the app elides the article before the days 8 and 11 (D-208).",
    ).toEqual([]);
  });
});
