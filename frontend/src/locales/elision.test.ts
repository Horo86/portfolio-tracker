import { beforeAll, describe, expect, it } from "vitest";

import i18n from "../i18n";
import en from "./en.json";
import historyEn from "./history.en.json";
import historyIt from "./history.it.json";
import it_ from "./it.json";
import priceEn from "./priceHistory.en.json";
import priceIt from "./priceHistory.it.json";
import sourcesEn from "./priceSources.en.json";
import sourcesIt from "./priceSources.it.json";
import securityEn from "./securitySettings.en.json";
import securityIt from "./securitySettings.it.json";
import twoFactorEn from "./twoFactor.en.json";
import twoFactorIt from "./twoFactor.it.json";

// Every Italian text with a date after a preposition reads "dall'8", "l'11" (D-208), the lazy
// screens' texts too; English is untouched.
const ITALIAN = [it_, historyIt, priceIt, sourcesIt, securityIt, twoFactorIt];
const ENGLISH = [en, historyEn, priceEn, sourcesEn, securityEn, twoFactorEn];

function leaves(node: unknown, prefix = ""): [string, string][] {
  if (typeof node === "string") return [[prefix, node]];
  if (node === null || typeof node !== "object") return [];
  return Object.entries(node).flatMap(([key, value]) =>
    leaves(value, prefix ? `${prefix}.${key}` : key),
  );
}

const values = (text: string, date: string) =>
  Object.fromEntries(
    [...text.matchAll(/\{\{\s*(\w+)/g)].map((m) => [m[1], date]),
  );

beforeAll(() => {
  for (const texts of ITALIAN)
    i18n.addResourceBundle("it", "translation", texts, true, false);
  for (const texts of ENGLISH)
    i18n.addResourceBundle("en", "translation", texts, true, false);
});

describe("Italian dates after a preposition", () => {
  const t = (key: string, options: object = {}) =>
    i18n.t(key, { lng: "it", ...options });

  it.each(["8 set 2026", "11 nov 2026"])(
    "never leave 'il %s' in any text",
    (date) => {
      const left: string[] = [];
      for (const [key, text] of ITALIAN.flatMap((texts) => leaves(texts))) {
        if (!text.includes("{{")) continue;
        const out = t(key, values(text, date));
        if (/\b(il|del|al|dal|nel|sul)\s+(8|11)\s/i.test(out))
          left.push(`${key}: ${out}`);
      }
      expect(left).toEqual([]);
    },
  );

  it("read as Italian wants for the history and price charts", () => {
    expect(
      t("history.summaryOne", {
        day: "8 set 2026",
        securities: "1 €",
        invested: "2 €",
      }),
    ).toBe(
      "L'8 set 2026 il valore dei titoli era 1 € e il capitale investito 2 €.",
    );
    expect(
      t("history.notes.stale", {
        from: "8 set 2026",
        to: "11 nov 2026",
      }).startsWith("Dall'8 set 2026 all'11 nov 2026 "),
    ).toBe(true);
    expect(
      t("history.notes.fxStart", { day: "11 nov 2026", currency: "USD" }),
    ).toBe(
      "Il grafico parte dall'11 nov 2026, il primo giorno con un cambio per USD.",
    );
    expect(t("history.step.WEEK", { day: "8 set 2026" })).toBe(
      "Un punto per settimana (la domenica), dall'8 set 2026.",
    );
    expect(t("priceHistory.readout.lastCloseOf", { day: "8 set 2026" })).toBe(
      "(dell'8 set 2026)",
    );
  });

  it("read as Italian wants for the holdings and the warnings", () => {
    expect(
      t("holding.valueLine", {
        quantity: "3",
        price: "10 €",
        date: "11 nov 2026",
      }),
    ).toBe("3 quote × 10 € · prezzo dell'11 nov 2026");
    expect(
      t("manualPrice.inUse", {
        price: "10 €",
        date: "8 set 2026",
        source: "a mano",
      }),
    ).toBe("Prezzo in uso: 10 € dell'8 set 2026 (a mano)");
    expect(
      t("warnings.INCOME_WITHOUT_HOLDING", {
        date: "8 set 2026",
        account: "Conto",
      }),
    ).toBe("L'8 set 2026 Conto non possiede questo titolo.");
    expect(t("about.builtOn", { date: "11 nov 2026, 14:30" })).toBe(
      "Compilata l'11 nov 2026, 14:30",
    );
  });

  it("keep the day 1 and other numbers as they are", () => {
    expect(t("history.step.WEEK", { day: "1 set 2026" })).toBe(
      "Un punto per settimana (la domenica), dal 1 set 2026.",
    );
    expect(t("priceHistory.readout.lastCloseOf", { day: "18 set 2026" })).toBe(
      "(del 18 set 2026)",
    );
  });

  it("leave English as it is", () => {
    const english = i18n.t("history.notes.fxStart", {
      lng: "en",
      day: "8 Sep 2026",
      currency: "USD",
    });
    expect(english).toContain("8 Sep 2026");
    expect(english).not.toContain("'8");
  });

  it("leave a call with returnObjects as it is", () => {
    expect(t("history.step", { returnObjects: true })).toEqual(
      historyIt.history.step,
    );
  });
});
