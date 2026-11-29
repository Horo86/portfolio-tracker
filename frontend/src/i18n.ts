import i18n from "i18next";
import { use } from "react";
import { initReactI18next, useTranslation } from "react-i18next";

import { elideItalianDates } from "./format/elision";
import { readPreference } from "./storage";

export const LANGUAGES = ["it", "en"] as const;
export type Language = (typeof LANGUAGES)[number];
export const LANGUAGE_KEY = "pt.language";

// Each language's texts are a chunk of their own (D-138): the first screen loads only the
// active language; the other comes when the user switches to it.
const TEXTS: Record<Language, () => Promise<{ default: object }>> = {
  it: () => import("./locales/it.json"),
  en: () => import("./locales/en.json"),
};

function initialLanguage(): Language {
  const stored = readPreference(LANGUAGE_KEY);
  if (stored === "it" || stored === "en") return stored;
  return navigator.language.toLowerCase().startsWith("it") ? "it" : "en";
}

// Screen readers pronounce the page in the language of <html lang>.
i18n.on("languageChanged", (language) => {
  document.documentElement.lang = language;
});

/** Loads a language's texts, once. */
export async function loadLanguage(language: Language): Promise<void> {
  if (i18n.hasResourceBundle(language, "translation")) return;
  const { default: texts } = await TEXTS[language]();
  i18n.addResourceBundle(language, "translation", texts);
}

let wanted: Language | null = null;

/** Switches once the texts are loaded, so no screen shows untranslated keys; the last
 * language asked wins when two switches overlap. Texts that cannot be loaded (e.g. in a tab
 * opened before an update, whose chunks are gone) leave the current language as it is. */
export async function changeLanguage(language: Language): Promise<void> {
  wanted = language;
  try {
    await loadLanguage(language);
  } catch {
    return;
  }
  // The screens' own texts already in use come in the new language too, so the screen does
  // not wait for them after the switch. One that cannot be loaded is asked again by its hook.
  await Promise.allSettled(
    [...extraTexts.keys()].map((texts) => loadTexts(texts, language)),
  );
  if (wanted === language && i18n.language !== language)
    await i18n.changeLanguage(language);
}

// Texts that only some screens need (two-factor authentication), a chunk of their own per
// language beside the first screen's (D-138): merged into the same bundle when a screen asks
// for them, so `t` reads them like any other text.
export type ScreenTexts = Record<Language, () => Promise<{ default: object }>>;

// A promise in the form React's `use` reads without waiting once it has settled.
type Tracked = Promise<void> & { status?: "fulfilled" };

const extraTexts = new Map<ScreenTexts, Map<Language, Tracked>>();

/** Loads a screen's texts in `language`, once, after the language's own texts. */
export function loadTexts(
  texts: ScreenTexts,
  language: Language,
): Promise<void> {
  const byLanguage = extraTexts.get(texts) ?? new Map<Language, Tracked>();
  extraTexts.set(texts, byLanguage);
  let loading = byLanguage.get(language);
  if (loading === undefined) {
    const tracked: Tracked = (async () => {
      await loadLanguage(language); // first: its bundle must not look loaded without them
      const { default: more } = await texts[language]();
      i18n.addResourceBundle(language, "translation", more, true, false);
    })();
    tracked.then(
      () => (tracked.status = "fulfilled"),
      () => byLanguage.delete(language), // asked again next time
    );
    byLanguage.set(language, tracked);
    loading = tracked;
  }
  return loading;
}

/** A screen that uses `texts` waits for them (Suspense) the first time only. `use` is called
 * on every render, so the hooks keep their order when React replays a suspended render; once
 * loaded the promise is marked fulfilled and `use` returns at once. */
export function useScreenTexts(texts: ScreenTexts): void {
  const { i18n: instance } = useTranslation();
  const language: Language = instance.language === "it" ? "it" : "en";
  use(loadTexts(texts, language));
}

/** The texts of `language`, or of the other language when they cannot be loaded. */
async function firstTexts(
  language: Language,
): Promise<{ language: Language; texts: object }> {
  const order = [language, ...LANGUAGES.filter((other) => other !== language)];
  for (const candidate of order) {
    try {
      return { language: candidate, texts: (await TEXTS[candidate]()).default };
    } catch {
      // try the next language
    }
  }
  return { language, texts: {} }; // none: the keys show, but the app still starts
}

/** Every Italian text, after interpolation: "dal 8 set" → "dall'8 set" (D-208). Only strings:
 * a call with `returnObjects` comes back as it is. */
export const italianElision = {
  type: "postProcessor" as const,
  name: "italianElision",
  process(
    value: unknown,
    _key: unknown,
    options: { lng?: string },
    translator: { language?: string },
  ) {
    const language = options?.lng ?? translator?.language ?? "";
    return typeof value === "string" && language.startsWith("it")
      ? elideItalianDates(value)
      : value;
  },
};

/** Settles once the first language's texts are loaded: the app renders after (main.tsx).
 * i18next is set up even when they cannot be loaded. */
export const i18nReady: Promise<void> = (async () => {
  const { language, texts } = await firstTexts(initialLanguage());
  await i18n
    .use(initReactI18next)
    .use(italianElision)
    .init({
      resources: { [language]: { translation: texts } },
      partialBundledLanguages: true,
      lng: language,
      fallbackLng: "en",
      interpolation: { escapeValue: false },
      postProcess: ["italianElision"],
    });
})();

export default i18n;
