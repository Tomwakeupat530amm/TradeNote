/** `<asset> <signed dollars> [note]`. Anything else is null: the bot never guesses. */
export interface ParsedTrade {
  asset: string;
  pnl: number;
  note: string;
}

const ASSET = String.raw`(?=[^\s]*[A-Za-z])([A-Za-z0-9._\/!:-]{1,20})`;
const AMOUNT = String.raw`([+-]?\$?|\$[+-])((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\d+,\d{1,2})`;
// Vietnamese uses a dot for thousands: `1.200` could be 1.2 or 1200, so neither is saved.
const AMBIGUOUS = /^\d+[.,]\d{3}$/;
// `MNQ 2 -120` or `MNQ -1 200`: the first number is probably not the amount.
const STARTS_WITH_NUMBER = /^(?:[+\-−$]\s*)*\.?\d/;
const MESSAGE = new RegExp(`^${ASSET}\\s+${AMOUNT}(?:\\s+([\\s\\S]*))?$`);

export function parseTradeMessage(text: string): ParsedTrade | null {
  const m = MESSAGE.exec(text.trim());
  if (!m) return null;
  const note = (m[4] ?? "").trim();
  if (AMBIGUOUS.test(m[3]) || STARTS_WITH_NUMBER.test(note)) return null;
  const value = Number(/^\d+,\d{1,2}$/.test(m[3]) ? m[3].replace(",", ".") : m[3].replace(/,/g, ""));
  if (!Number.isFinite(value) || value === 0) return null;
  return { asset: m[1], pnl: m[2].includes("-") ? -value : value, note };
}
