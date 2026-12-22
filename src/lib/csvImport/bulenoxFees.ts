/**
 * Bulenox "Tradovate accounts, all-in rates per filled contract" (USD, round turn).
 * Updated Nov 16, 2026. Source: https://bulenox.com/help-center/qualification (Qualification > Commissions).
 */
const ROUND_TURN: Record<string, number> = {
  EMD: 5.74, ES: 5.74, RTY: 5.74, NQ: 5.74, MES: 1.88, MNQ: 1.88, M2K: 1.88,
  MBT: 3.48, MET: 1.38,
  "6A": 6.18, M6A: 1.66, "6B": 6.18, M6B: 1.66, "6C": 6.18, "6E": 6.18, M6E: 1.66,
  "6J": 6.18, "6M": 6.18, "6N": 6.18, "6S": 6.18,
  GF: 7.18, HE: 7.18, LE: 7.18,
  YM: 5.74, MYM: 1.88,
  ZL: 7.28, ZM: 7.24, ZS: 7.24, ZW: 7.28,
  CL: 5.98, MCL: 2.38, NG: 6.18, QG: 3.98, QM: 5.38, RB: 5.98,
  PL: 6.28, GC: 6.28, MGC: 2.58, HG: 6.28, SI: 6.28,
};

/** Round-turn fee per contract for a symbol like `MNQH7` (-> `MNQ`); null when not in the table. */
export function bulenoxRoundTurnFee(symbol: string): number | null {
  const upper = symbol.trim().toUpperCase();
  const root = /^(.+?)[FGHJKMNQUVXZ]\d{1,2}$/.exec(upper)?.[1] ?? upper;
  return ROUND_TURN[root] ?? null;
}
