import { describe, expect, it } from "vitest";

import { italianElision } from "../i18n";
import { elideItalianDates } from "./elision";

describe("elideItalianDates", () => {
  it.each([
    ["il 8 set 2026", "l'8 set 2026"],
    ["Il 8 set 2026", "L'8 set 2026"],
    ["del 8 set 2026", "dell'8 set 2026"],
    ["Del 11 nov 2026", "Dell'11 nov 2026"],
    ["al 11 nov 2026", "all'11 nov 2026"],
    ["Al 8 gen", "All'8 gen"],
    ["dal 8 set 2026", "dall'8 set 2026"],
    ["Dal 11 dic 2026", "Dall'11 dic 2026"],
    ["nel 8 mar", "nell'8 mar"],
    ["Nel 11 apr", "Nell'11 apr"],
    ["sul 8 mag", "sull'8 mag"],
    ["Sul 11 giu", "Sull'11 giu"],
    ["Dal 8 al 11 nov", "Dall'8 all'11 nov"],
    ["il 8 e 9 nov", "l'8 e 9 nov"],
    ["tra il 8 ott 2026 e il 11 ott 2026", "tra l'8 ott 2026 e l'11 ott 2026"],
    ["prezzo del 8 set", "prezzo dell'8 set"],
    ["del 11 giugno", "dell'11 giugno"],
    ["dal 8 settembre 2026", "dall'8 settembre 2026"],
    ["Compilata il 8 set 2026, 14:30", "Compilata l'8 set 2026, 14:30"],
    ["(del 8 lug 2026)", "(dell'8 lug 2026)"],
    ["il 8 ago 2026", "l'8 ago 2026"],
  ])("%s → %s", (text, expected) => {
    expect(elideItalianDates(text)).toBe(expected);
  });

  it.each([
    "il 1 nov 2026",
    "dal 1 nov",
    "il 18 nov 2026",
    "del 28 feb",
    "al 80 set",
    "il 8%",
    "del 11 settimane",
    "il 8 marzolino",
    "dal 8 al 9",
    "il 8 e 18",
    "dal: 8 set 2026",
    "Nessuna data qui.",
    "on 8 Sep 2026, from 11 Nov 2026",
    "Il valore del titolo",
  ])("leaves %s as it is", (text) => {
    expect(elideItalianDates(text)).toBe(text);
  });
});

describe("italianElision post-processor", () => {
  const process = (value: unknown, lng?: string, language?: string) =>
    italianElision.process(value, "key", { lng }, { language });

  it("rewrites Italian, also as it-IT", () => {
    expect(process("il 8 set 2026", "it")).toBe("l'8 set 2026");
    expect(process("il 8 set 2026", "it-IT")).toBe("l'8 set 2026");
    expect(process("il 8 set 2026", undefined, "it")).toBe("l'8 set 2026");
  });

  it("leaves English as it is", () => {
    expect(process("il 8 set 2026", "en")).toBe("il 8 set 2026");
    expect(process("il 8 set 2026", undefined, "en")).toBe("il 8 set 2026");
  });

  it("leaves anything that is not a string as it is", () => {
    const object = { a: "il 8 set 2026" };
    const list = ["il 8 set 2026"];
    expect(process(object, "it")).toBe(object);
    expect(process(list, "it")).toBe(list);
  });
});
