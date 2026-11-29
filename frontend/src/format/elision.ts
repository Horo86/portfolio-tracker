// Italian elides the article before the days 8 and 11 ("otto", "undici" start with a vowel):
// "dall'8 set 2026", "l'11 nov 2026", not "dal 8", "il 11" (D-208). The texts write "il {{date}}",
// "dal {{from}}"…; the i18next post-processor of i18n.ts rewrites every Italian text after
// interpolation, so no text has to do it itself. Only 8 and 11 followed by a month, abbreviated as
// the app writes it or in full, or by a range that ends in a month ("Dal 8 al 11 nov"): "il 1 nov",
// "il 18 nov", "il 8%" stay as they are.

const MONTH =
  "(?:gen(?:naio)?|feb(?:braio)?|mar(?:zo)?|apr(?:ile)?|mag(?:gio)?|giu(?:gno)?|lug(?:lio)?" +
  "|ago(?:sto)?|set(?:tembre)?|ott(?:obre)?|nov(?:embre)?|dic(?:embre)?)\\.?(?!\\p{L})";

const PATTERN = new RegExp(
  `\\b(il|Il|del|Del|al|Al|dal|Dal|nel|Nel|sul|Sul)\\s+(8|11)(?=\\s+(?:(?:al|e)\\s+\\d{1,2}\\s+)?${MONTH})`,
  "gu",
);

/** "il 8 set" → "l'8 set", "Dal 8 al 11 nov" → "Dall'8 all'11 nov"; anything else unchanged. */
export function elideItalianDates(text: string): string {
  return text.replace(PATTERN, (_match, word: string, day: string) => {
    const elided =
      word.toLowerCase() === "il" ? (word === "Il" ? "L" : "l") : `${word}l`;
    return `${elided}'${day}`;
  });
}
