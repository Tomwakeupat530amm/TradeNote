import { nextDayKey } from "@/lib/hardStop";
import { tradingDayKey, type ResetOverride } from "@/lib/tradingDay";

export interface ComparableTrade {
  asset: string;
  pnl: number;
  date?: string;
  grossPnl?: number | null;
  externalId?: string | null;
}

export type ExistingTrade = ComparableTrade & { accountId: string };

/** `MNQH7`, `MNQ 03-27`, `/MNQ` -> `MNQ`; `BTC-PERP` -> `BTC`. */
export function rootSymbol(asset: string): string {
  const s = asset.trim().toUpperCase().replace(/^\/+/, "").split(/\s+/)[0].replace(/[-_.]?PERP$/, "");
  // Futures month code + year. The root keeps 2+ characters, so `EU50` stays whole.
  return s.replace(/^([A-Z0-9]{2,}?)[FGHJKMNQUVXZ]\d{1,2}$/, "$1");
}

/** Logged by hand (no external ID) or by the Telegram bot, not by a CSV. */
function isHandLogged(t: ComparableTrade): boolean {
  const ext = t.externalId?.trim();
  return !ext || ext.startsWith("tg:");
}

/** Smallest difference to the row's net or gross within max($5, 5%), same sign; null = no match. */
function amountGap(manual: number, row: ComparableTrade): number | null {
  let best: number | null = null;
  for (const value of [row.pnl, row.grossPnl]) {
    if (value == null || Math.sign(value) !== Math.sign(manual)) continue;
    const gap = Math.abs(value - manual);
    if (gap <= Math.max(5, Math.abs(value) * 0.05) + 1e-9 && (best === null || gap < best)) best = gap;
  }
  return best;
}

/**
 * Indexes of CSV rows that look like a trade already logged by hand in the same account.
 * One to one: one hand-logged trade hides only one row. A hand log carries the time it was typed,
 * so it may also sit one trading day after the row. Same-day pairs win, then the nearest amount.
 * The value is true for such a next-day ("logged later") pair.
 */
export function findLikelyManualDuplicates(
  rows: readonly ComparableTrade[],
  existing: readonly ExistingTrade[],
  options: { accountId: string; tz: string; resetOverride?: ResetOverride | null },
): Map<number, boolean> {
  const dayOf = (date: string) => tradingDayKey(date, options.tz, options.resetOverride);
  const manual = existing
    .filter((t) => t.accountId === options.accountId && isHandLogged(t) && t.date)
    .map((t) => ({ pnl: Number(t.pnl), root: rootSymbol(t.asset), day: dayOf(t.date!) }));

  const pairs: Array<{ row: number; manual: number; gap: number; late: boolean }> = [];
  rows.forEach((row, i) => {
    if (!row.date || manual.length === 0) return;
    const root = rootSymbol(row.asset);
    const day = dayOf(row.date);
    const dayAfter = nextDayKey(day);
    manual.forEach((m, j) => {
      if (m.root !== root || (m.day !== day && m.day !== dayAfter)) return;
      const gap = amountGap(m.pnl, row);
      if (gap !== null) pairs.push({ row: i, manual: j, gap, late: m.day !== day });
    });
  });

  const hidden = new Map<number, boolean>();
  const used = new Set<number>();
  for (const p of pairs.sort((a, b) => Number(a.late) - Number(b.late) || a.gap - b.gap || a.row - b.row)) {
    if (hidden.has(p.row) || used.has(p.manual)) continue;
    hidden.set(p.row, p.late);
    used.add(p.manual);
  }
  return hidden;
}
