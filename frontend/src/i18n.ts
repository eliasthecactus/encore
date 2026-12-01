/**
 * Translations. Every visitor sees Encore in their browser's language: German, French, Italian or
 * Spanish when the browser prefers one of them, English otherwise.
 *
 * Keys live in locales/en.ts; the other languages must have every key (checked by TypeScript).
 * "{name}" in a text is filled from the vars. Plural texts have a "_one" and an "_other" key.
 */
import { de } from "./locales/de";
import { en } from "./locales/en";
import { es } from "./locales/es";
import { fr } from "./locales/fr";
import { it } from "./locales/it";

export type Key = keyof typeof en;
export type Dict = Record<Key, string>;
type PluralBase = Key extends infer K ? (K extends `${infer B}_one` ? B : never) : never;

const LANGS = { en, de, fr, it, es } satisfies Record<string, Dict>;
export type Lang = keyof typeof LANGS;

function detect(): Lang {
  // For testing a language without changing the browser: localStorage "encore.lang" = "de" etc.
  try {
    const forced = localStorage.getItem("encore.lang");
    if (forced && forced in LANGS) return forced as Lang;
  } catch {
    /* no storage */
  }
  const prefs = typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const p of prefs) {
    const base = (p || "").toLowerCase().split("-")[0];
    if (base in LANGS) return base as Lang;
  }
  return "en";
}

export const lang: Lang = detect();
const dict: Dict = LANGS[lang];
const plural = new Intl.PluralRules(lang);

if (typeof document !== "undefined") document.documentElement.lang = lang;

export type Vars = Record<string, string | number>;

export function t(key: Key, vars?: Vars): string {
  const s = dict[key] ?? en[key] ?? key;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] !== undefined ? String(vars[k]) : m)) : s;
}

/** Plural: tn("library.count", 3) uses "library.count_other" with {n} = 3. */
export function tn(base: PluralBase, n: number, vars?: Vars): string {
  const form = plural.select(n) === "one" ? "one" : "other";
  return t(`${base}_${form}` as Key, { n, ...vars });
}

/** A translated message for an error from Encore, the server's own text when there is no translation. */
export function errorText(e: unknown): string {
  const err = e as { code?: string; message?: string; extra?: Record<string, unknown> };
  const key = `error.${err?.code}` as Key;
  if (err?.code && key in dict) {
    const vars: Vars = {};
    for (const [k, v] of Object.entries(err.extra ?? {})) if (typeof v === "string" || typeof v === "number") vars[k] = v;
    if (typeof vars.wait === "number") vars.wait = waitText(vars.wait);
    return t(key, vars);
  }
  return err?.message || t("error.unknown");
}

/** "45 s" / "3 min" */
export function waitText(seconds: number): string {
  return seconds < 90 ? t("time.seconds", { n: Math.max(1, Math.ceil(seconds)) }) : t("time.minutes", { n: Math.ceil(seconds / 60) });
}

const relative = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });

/** "5 minutes ago", "in 3 hours" in the visitor's language. */
export function ago(unixSeconds: number): string {
  const diff = unixSeconds - Date.now() / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return relative.format(0, "minute");
  if (abs < 3600) return relative.format(Math.round(diff / 60), "minute");
  if (abs < 86400 * 2) return relative.format(Math.round(diff / 3600), "hour");
  return relative.format(Math.round(diff / 86400), "day");
}
