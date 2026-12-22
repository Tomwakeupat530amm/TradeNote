/** `<asset> <signed dollars> [note]`. Anything else is null: the bot never guesses. */
export interface ParsedTrade {
  asset: string;
  pnl: number;
  note: string;
}

const ASSET = String.raw`(?=[^\s]*[A-Za-z])([A-Za-z0-9._\/!:-]{1,20})`;
const AMOUNT = String.raw`([+-]?\$?|\$[+-])((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)`;
const MESSAGE = new RegExp(`^${ASSET}\\s+${AMOUNT}(?:\\s+([\\s\\S]*))?$`);

export function parseTradeMessage(text: string): ParsedTrade | null {
  const m = MESSAGE.exec(text.trim());
  if (!m) return null;
  const value = Number(m[3].replace(/,/g, ""));
  if (!Number.isFinite(value) || value === 0) return null;
  return { asset: m[1], pnl: m[2].includes("-") ? -value : value, note: (m[4] ?? "").trim() };
}
