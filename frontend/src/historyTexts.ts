import type { ScreenTexts } from "./i18n";

// The texts of the dashboard's history card (D-206): a chunk of their own per language, loaded
// with the card after the figures, never with the first screen (D-138).
export const HISTORY_TEXTS: ScreenTexts = {
  it: () => import("./locales/history.it.json"),
  en: () => import("./locales/history.en.json"),
};

// The price chart's own texts (D-207), its chunk apart from the dashboard card's: the card
// loads both, the shared ones (ranges, steps, the stale and update notes) from HISTORY_TEXTS.
export const PRICE_HISTORY_TEXTS: ScreenTexts = {
  it: () => import("./locales/priceHistory.it.json"),
  en: () => import("./locales/priceHistory.en.json"),
};
