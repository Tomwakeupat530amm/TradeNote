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
 * One to one, nearest amount first: one hand-logged trade hides only one row.
 */
export function findLikelyManualDuplicates(
  rows: readonly ComparableTrade[],
  existing: readonly ExistingTrade[],
  options: { accountId: string; tz: string; resetOverride?: ResetOverride | null },
): Set<number> {
  const dayOf = (date: string) => tradingDayKey(date, options.tz, options.resetOverride);
  const manual = existing
    .filter((t) => t.accountId === options.accountId && isHandLogged(t) && t.date)
    .map((t) => ({ pnl: Number(t.pnl), root: rootSymbol(t.asset), day: dayOf(t.date!) }));

  const pairs: Array<{ row: number; manual: number; gap: number }> = [];
  rows.forEach((row, i) => {
    if (!row.date || manual.length === 0) return;
    const root = rootSymbol(row.asset);
    const day = dayOf(row.date);
    manual.forEach((m, j) => {
      if (m.root !== root || m.day !== day) return;
      const gap = amountGap(m.pnl, row);
      if (gap !== null) pairs.push({ row: i, manual: j, gap });
    });
  });

  const hidden = new Set<number>();
  const used = new Set<number>();
  for (const p of pairs.sort((a, b) => a.gap - b.gap || a.row - b.row)) {
    if (hidden.has(p.row) || used.has(p.manual)) continue;
    hidden.add(p.row);
    used.add(p.manual);
  }
  return hidden;
}
