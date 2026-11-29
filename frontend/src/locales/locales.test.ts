import { createInstance, type TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import { ApiError } from "../api/client";
import { errorText, issueText, KNOWN_ERROR_CODES, KNOWN_ISSUE_CODES } from "../errors";
import i18n from "../i18n";
import en from "./en.json";
import historyEn from "./history.en.json";
import historyIt from "./history.it.json";
import it_ from "./it.json";
import priceEn from "./priceHistory.en.json";
import priceIt from "./priceHistory.it.json";
import securityEn from "./securitySettings.en.json";
import securityIt from "./securitySettings.it.json";
import twoFactorEn from "./twoFactor.en.json";
import twoFactorIt from "./twoFactor.it.json";

function keys(node: unknown, prefix = ""): string[] {
  if (node === null || typeof node !== "object") return [prefix];
  return Object.entries(node).flatMap(([key, value]) =>
    keys(value, prefix ? `${prefix}.${key}` : key),
  );
}

describe("translation files", () => {
  it("have the same keys in Italian and English", () => {
    expect(keys(it_).sort()).toEqual(keys(en).sort());
  });

  it("have the same keys in Italian and English for two-factor authentication too", () => {
    expect(keys(twoFactorIt).sort()).toEqual(keys(twoFactorEn).sort());
    // Merged into the same bundle when a screen asks for them: they must not replace any key.
    expect(Object.keys(twoFactorEn)).toEqual(["twoFactor"]);
    expect(keys(en).some((key) => key.startsWith("twoFactor."))).toBe(false);
  });

  it("have the same keys in Italian and English for the security card too (D-182)", () => {
    expect(keys(securityIt).sort()).toEqual(keys(securityEn).sort());
    expect(Object.keys(securityEn)).toEqual(["securitySettings"]);
    expect(keys(en).some((key) => key.startsWith("securitySettings."))).toBe(false);
    for (const key of keys(securityEn)) {
      const value = key.split(".").reduce<unknown>((node, part) => (node as never)[part], securityEn);
      expect(typeof value === "string" && value.trim() !== "", key).toBe(true);
    }
  });

  it("have the same keys in Italian and English for the history card too (D-206)", () => {
    expect(keys(historyIt).sort()).toEqual(keys(historyEn).sort());
    expect(Object.keys(historyEn)).toEqual(["history"]);
    expect(keys(en).some((key) => key.startsWith("history."))).toBe(false);
    // A stale stretch of one day has its own text in both languages, beside "from … to …".
    for (const file of [historyIt, historyEn]) {
      expect(file.history.notes.staleOneDay).toContain("{{day}}");
      expect(file.history.notes.stale).toContain("{{from}}");
    }
    for (const key of keys(historyIt)) {
      const value = key.split(".").reduce<unknown>((node, part) => (node as never)[part], historyIt);
      expect(value, key).not.toMatch(/liquidit|manual/i); // "cassa", "a mano"
    }
  });

  it("have the same keys in Italian and English for the price chart too (D-207)", () => {
    expect(keys(priceIt).sort()).toEqual(keys(priceEn).sort());
    expect(Object.keys(priceEn)).toEqual(["priceHistory"]);
    expect(keys(en).some((key) => key.startsWith("priceHistory."))).toBe(false);
    expect(keys(historyEn).some((key) => key.startsWith("priceHistory."))).toBe(false);
    for (const key of keys(priceIt)) {
      const value = key.split(".").reduce<unknown>((node, part) => (node as never)[part], priceIt);
      expect(typeof value === "string" && value.trim() !== "", key).toBe(true);
      expect(value, key).not.toMatch(/liquidit|manual/i); // "cassa", "a mano"
    }
  });

  it("have no empty text", () => {
    const files = [
      ["it", it_],
      ["en", en],
      ["twoFactor.it", twoFactorIt],
      ["twoFactor.en", twoFactorEn],
      ["history.it", historyIt],
      ["history.en", historyEn],
    ] as const;
    for (const [name, file] of files) {
      for (const key of keys(file)) {
        const value = key.split(".").reduce<unknown>((node, part) => (node as never)[part], file);
        expect(typeof value === "string" && value.trim() !== "", `${name}: ${key}`).toBe(true);
      }
    }
  });

  it("say cash and manual prices with one word each in Italian (slice 6)", () => {
    for (const key of keys(it_)) {
      const value = key.split(".").reduce<unknown>((node, part) => (node as never)[part], it_);
      expect(value, key).not.toMatch(/liquidit|manual/i); // "cassa", "a mano"
    }
  });

  it("have a text for every known error code", () => {
    const errorKeys = new Set(Object.keys(en.errors));
    for (const code of KNOWN_ERROR_CODES) expect(errorKeys, code).toContain(code);
  });

  it("have a text for every known field issue code", () => {
    const issueKeys = new Set(Object.keys(en.issues));
    for (const code of KNOWN_ISSUE_CODES) expect(issueKeys, code).toContain(code);
  });
});

describe("issueText", () => {
  it("translates a known issue and names an unknown one", () => {
    const t = i18n.getFixedT("en") as TFunction;
    expect(issueText(t, "must_be_positive")).toBe("Enter a number greater than zero.");
    expect(issueText(t, "something_new")).toBe("Not valid (code something_new).");
  });
});

describe("errorText", () => {
  const t = i18n.getFixedT("en") as TFunction;

  it("translates the code, never the server detail", () => {
    expect(errorText(t, new ApiError(401, "INVALID_CREDENTIALS"))).toBe(
      "Wrong username or password.",
    );
  });

  it("names an unknown code and survives non-API errors", () => {
    expect(errorText(t, new ApiError(409, "SOMETHING_NEW"))).toBe(
      "Something went wrong (code SOMETHING_NEW).",
    );
    expect(errorText(t, new Error("boom"))).toBe("Something went wrong (code ?).");
  });

  it("uses the text of a code missing from the known list", async () => {
    const other = createInstance();
    await other.init({
      lng: "en",
      resources: {
        en: {
          translation: {
            errors: { UNKNOWN: "Unknown {{code}}.", IMPORT_EXAMPLE_NEW: "An example text." },
          },
        },
      },
    });
    expect(errorText(other.t, new ApiError(422, "IMPORT_EXAMPLE_NEW"))).toBe("An example text.");
    expect(errorText(t, new ApiError(422, "retryLater"))).toBe(
      "Something went wrong (code retryLater).",
    );
  });

  it("tells how long to wait after too many attempts", () => {
    expect(errorText(t, new ApiError(429, "TOO_MANY_ATTEMPTS", {}, 60))).toBe(
      "Too many attempts. Try again in 1 minute.",
    );
    expect(errorText(t, new ApiError(429, "TOO_MANY_ATTEMPTS", {}, 61))).toBe(
      "Too many attempts. Try again in 2 minutes.",
    );
    expect(errorText(t, new ApiError(429, "TOO_MANY_ATTEMPTS"))).toBe(
      "Too many attempts. Try again later.",
    );
    const tIt = i18n.getFixedT("it") as TFunction;
    expect(errorText(tIt, new ApiError(429, "TOO_MANY_ATTEMPTS", {}, 900))).toBe(
      "Troppi tentativi. Riprova tra 15 minuti.",
    );
  });

  it("tells how long the price source is busy, and names the market data errors", () => {
    expect(errorText(t, new ApiError(503, "MARKET_DATA_BUSY", { retry_after: 30 }, 30))).toBe(
      "The price source is busy. Try again in 30 seconds.",
    );
    expect(errorText(t, new ApiError(503, "MARKET_DATA_BUSY", {}, 1))).toBe(
      "The price source is busy. Try again in 1 second.",
    );
    expect(errorText(t, new ApiError(503, "MARKET_DATA_BUSY"))).toBe(
      "The price source is busy. Try again later.",
    );
    for (const code of ["MARKET_DATA_OFF", "MARKET_DATA_BUSY", "MARKET_DATA_UNAVAILABLE"]) {
      expect(KNOWN_ERROR_CODES, code).toContain(code);
    }
    const tIt = i18n.getFixedT("it") as TFunction;
    expect(errorText(tIt, new ApiError(503, "MARKET_DATA_BUSY", {}, 12))).toBe(
      "La fonte dei prezzi è occupata. Riprova tra 12 secondi.",
    );
  });
});
