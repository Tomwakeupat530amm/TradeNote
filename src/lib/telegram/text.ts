/** Bot strings live in messages/*.json (namespace TelegramBot); plain `{name}` substitution, no ICU. */
import en from "../../../messages/en.json";
import vi from "../../../messages/vi.json";

export type BotLocale = "en" | "vi";
export type BotKey = keyof typeof en.TelegramBot;

export function toBotLocale(value: unknown): BotLocale {
  return value === "en" ? "en" : "vi";
}

export function botText(locale: BotLocale, key: BotKey, values: Record<string, string | number> = {}): string {
  const catalog = locale === "en" ? en.TelegramBot : vi.TelegramBot;
  return catalog[key].replace(/\{(\w+)\}/g, (match, name) => String(values[name] ?? match));
}
