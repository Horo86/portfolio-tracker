// Expected Italian texts as the app writes them, for the end-to-end tests. The app elides the
// article before the days 8 and 11 ("dell'8 dic 2026", "l'11 nov 2026", D-208) in every Italian
// text; a test that writes "del ${day}" by hand fails on those two days of every month. So every
// expected Italian text with a date after a preposition goes through `italian()`, which applies
// the app's own rule (src/format/elision.ts): the rule is written once. No Playwright import
// here, so Vitest can check it too (src/format/italianExpected.test.ts).
import { formatDay } from "../src/format/date";
import { elideItalianDates } from "../src/format/elision";

/** The text as the app writes it in Italian: `italian(\`Prezzo del ${shownIt(day)} salvato.\`)`. */
export function italian(text: string): string {
  return elideItalianDates(text);
}

/** A day as the Italian pages write it ("8 dic 2026"). */
export function shownIt(day: string): string {
  return formatDay(day, "it");
}
