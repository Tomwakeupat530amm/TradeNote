import { computeConsistencyGuidance } from "@/lib/dashboardMath";
import { accountResetOverride, computePropRiskSnapshot, resolveBrokerMatch, type PropRiskPayout, type PropRiskTrade } from "@/lib/propRisk";
import { nowTradingDayKey, tradingDayKey, type ResetOverride } from "@/lib/tradingDay";
import type { Account, PayoutProgram } from "@/store/useAccountStore";

// Source: official rules read 2026-12-22 (bulenox-help-2026-12-22.txt, vest-claiming-profit.md).
// Where a rule is ambiguous the stricter ("not yet") reading is used.
type Size = 25000 | 50000 | 100000 | 150000;
type BySize<T = number> = Record<Size, T>;

const MASTER = {
  days: 10,
  min: 1000,
  percent: 40,
  reserve: { 25000: 1600, 50000: 2600, 100000: 3100, 150000: 4600 } as BySize,
  /** Payouts 1-3; from the 4th the request must be below half of total profit instead. */
  cap: { 25000: 1000, 50000: 1500, 100000: 1750, 150000: 2000 } as BySize,
};

const MOMENTUM = {
  days: 5,
  percent: 35,
  dayMin: { 25000: 100, 50000: 150, 100000: 200, 150000: 250 } as BySize,
  minBalance: { 25000: 26500, 50000: 53000, 100000: 104500, 150000: 156500 } as BySize,
  min: { 25000: 500, 50000: 1000, 100000: 1000, 150000: 1000 } as BySize,
  reserve: { 25000: 1000, 50000: 2000, 100000: 3000, 150000: 4500 } as BySize,
  /** Payout 1, 2, 3, 4+. */
  cap: {
    25000: [1000, 1000, 1000, 1000],
    50000: [1500, 2000, 2500, 3000],
    100000: [2000, 2500, 3000, 4000],
    150000: [2500, 3000, 4000, 5000],
  } as BySize<number[]>,
  laterGoal: { 25000: 1000, 50000: 2000, 100000: 3500, 150000: 5000 } as BySize,
};

const FAST_TRACK = {
  min: 1000,
  percent: [20, 25, 30],
  firstGoal: { 25000: 1500, 50000: 3000, 100000: 6000, 150000: 9000 } as BySize,
  laterGoal: { 25000: 1000, 50000: 2000, 100000: 3000, 150000: 4500 } as BySize,
  /** Payouts 1-3, 4+. */
  cap: { 25000: [1000, 1250], 50000: [2000, 2500], 100000: [2500, 3000], 150000: [3000, 3500] } as BySize<number[]>,
};

const BULENOX_SPLIT = 90;
const CHICAGO_TZ = "America/Chicago";
const FRIDAY_CUTOFF_MINUTES = 23 * 60 + 59; // 23:59 CT
const chicagoPartsFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: CHICAGO_TZ,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});
const SHORT_DAY_EN = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const SHORT_DAY_VI = new Intl.DateTimeFormat("vi-VN", { day: "numeric", month: "numeric", timeZone: "UTC" });
/** Summed P&L is rounded to cents so float noise never adds a dollar to a gap. */
const cents = (n: number) => Math.round(n * 100) / 100;
export const VEST_SPLITS = [70, 80, 90, 95] as const;
export const INACTIVITY_WARN_DAYS = 5;

/** Calendar days between the trading day of `date` and today's. */
export function tradingDaysSince(date: Date, tz: string, override: ResetOverride | null, now: Date): number {
  return Math.round((Date.parse(nowTradingDayKey(tz, override, now)) - Date.parse(tradingDayKey(date, tz, override))) / 86_400_000);
}

/** Non-archived Bulenox Master-tier funded account (Master, Momentum, Fast Track). */
export function isBulenoxMasterAccount(account: Account): boolean {
  return (
    account.rules?.archived !== true &&
    Boolean(account.type?.endsWith(" - Funded")) &&
    (account.rules?.payoutProgram?.startsWith("bulenox") ?? false)
  );
}

/** Trading days since last logged trade for a Bulenox Master-tier account once it reaches the warning (>= 5). */
export function bulenoxInactiveDays(
  account: Account,
  ownTrades: readonly Pick<PropRiskTrade, "date">[],
  tz: string,
  now: Date = new Date(),
): number | null {
  if (!isBulenoxMasterAccount(account) || ownTrades.length === 0) return null;
  const last = Math.max(...ownTrades.map((t) => new Date(t.date).getTime()));
  if (!Number.isFinite(last)) return null;
  const gap = tradingDaysSince(new Date(last), tz, accountResetOverride(account), now);
  return gap >= INACTIVITY_WARN_DAYS ? gap : null;
}

export interface BulenoxPayoutCycleDates {
  /** YYYY-MM-DD of the upcoming Friday 23:59 CT cutoff. */
  cutoffDate: string;
  /** YYYY-MM-DD of the following Wednesday payout date. */
  payoutDate: string;
}

/**
 * Upcoming Bulenox weekly payout cutoff (Friday 23:59 CT) and following Wednesday payout date.
 * Computed in America/Chicago via Intl.DateTimeFormat (DST-safe).
 */
export function nextBulenoxPayoutDates(now: Date = new Date()): BulenoxPayoutCycleDates {
  const parts = chicagoPartsFormatter.formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  const year = get("year");
  const month = get("month");
  const day = get("day");
  const hour = get("hour") % 24;
  const minute = get("minute");

  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0=Sun..5=Fri..6=Sat
  const pastCutoff = dow === 5 && hour * 60 + minute >= FRIDAY_CUTOFF_MINUTES;
  const daysToFriday = pastCutoff ? 7 : (5 - dow + 7) % 7;

  const isoDate = (offset: number) => {
    const d = new Date(Date.UTC(year, month - 1, day + offset));
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(d.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${dd}`;
  };

  return {
    cutoffDate: isoDate(daysToFriday),
    payoutDate: isoDate(daysToFriday + 5),
  };
}

/** Format a YYYY-MM-DD calendar date concisely without timezone shifting (EN: "Dec 25", VI: "25/12"). */
export function formatShortCalendarDate(isoDate: string, locale: "en" | "vi"): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d, 12));
  return (locale === "vi" ? SHORT_DAY_VI : SHORT_DAY_EN).format(utc);
}

/** Trader's share in percent of a gross payout; null when unknown. */
export function payoutSplit(account: Account): number | null {
  const program = account.rules?.payoutProgram;
  if (!program) return null;
  return program === "vest_funded" ? (account.rules.profitSplit ?? null) : BULENOX_SPLIT;
}

export type PayoutCondition =
  | { key: "days"; ok: boolean; have: number; need: number; missing: number; dayMin: number | null }
  | { key: "balance"; ok: boolean; missing: number }
  | { key: "goal"; ok: boolean; have: number; need: number; missing: number }
  | { key: "bestDay"; ok: boolean; percent: number | null; limit: number; missing: number }
  | { key: "minimum"; ok: boolean; min: number; missing: number };

export interface PayoutStatus {
  program: PayoutProgram;
  eligible: boolean;
  /** Largest gross request right now (whole dollars); 0 when any condition fails. */
  available: number;
  /** Trader's share of `available`; null when the split is unknown. */
  receive: number | null;
  conditions: PayoutCondition[];
  /** A broker match newer than the last payout: cycle trades before it are not in the app. */
  historyIncomplete: boolean;
  /** Bulenox Master only: calendar days without a trade, once it reaches the warning. */
  inactiveDays: number | null;
}

export function computePayoutStatus(
  account: Account,
  allTrades: readonly PropRiskTrade[],
  allPayouts: readonly PropRiskPayout[],
  { tz, now = new Date() }: { tz: string; now?: Date },
): PayoutStatus | null {
  const program = account.rules?.payoutProgram;
  if (!program || !account.type?.endsWith(" - Funded")) return null;
  const size = account.initialBalance as Size;
  // Vest has no per-size table; every Bulenox table does, and is never interpolated.
  if (program !== "vest_funded" && !(size in MASTER.reserve)) return null;

  const trades = allTrades.filter((t) => t.accountId === account.id);
  const payouts = allPayouts.filter((p) => p.accountId === account.id && p.amount > 0);
  const override = accountResetOverride(account);
  const count = payouts.length;
  const since = Math.max(...payouts.map((p) => new Date(p.date).getTime())); // -Infinity without payouts
  const cycle = trades.filter((t) => new Date(t.date).getTime() > since);

  const byDay = new Map<string, number>();
  for (const t of cycle) {
    const key = tradingDayKey(t.date, tz, override);
    byDay.set(key, (byDay.get(key) ?? 0) + t.pnl);
  }
  const days = [...byDay.values()].map(cents);
  const cycleProfit = cents(days.reduce((a, b) => a + b, 0));
  const bestDay = Math.max(0, ...days);

  // Same balance as propRisk: recorded payouts are gross amounts taken from the account.
  const snapshot = computePropRiskSnapshot(trades, account, { tz, payouts, now });
  const balance = cents(snapshot.currentBalance);
  const profit = cents(balance - size);

  const conditions: PayoutCondition[] = [];
  const addDays = (need: number, dayMin: number | null) => {
    const have = dayMin === null ? days.length : days.filter((pnl) => pnl >= dayMin).length;
    conditions.push({ key: "days", ok: have >= need, have, need, missing: Math.max(0, need - have), dayMin });
  };
  const addGoal = (need: number, have: number) => {
    conditions.push({ key: "goal", ok: have >= need, have, need, missing: Math.max(0, Math.ceil(need - have)) });
  };
  const addBestDay = (limit: number) => {
    const ok = cycleProfit > 0 && bestDay * 100 <= limit * cycleProfit;
    const guidance = computeConsistencyGuidance(
      {
        hasRule: true,
        limit,
        maxDailyProfit: bestDay,
        maxDailyProfitDate: "",
        currentConsistency: 0,
        isViolated: !ok,
        sincePayoutDate: null,
      },
      cycle,
      tz,
      override,
      now,
    );
    // The guidance has no amount while the cycle is not in profit; same formula then.
    const needed = guidance.profitNeededToClear ?? (bestDay * 100) / limit - cycleProfit;
    conditions.push({
      key: "bestDay",
      ok,
      percent: cycleProfit > 0 ? (bestDay / cycleProfit) * 100 : null,
      limit,
      missing: ok ? 0 : Math.max(0, Math.ceil(needed)),
    });
  };
  // `room` = what may leave the account; `needs` = extra profit that lifts each limit to the minimum.
  const addAmounts = (min: number, minBalance: number, rooms: number[], needs: number[]) => {
    const missingBalance = Math.max(0, Math.ceil(minBalance - balance));
    conditions.push({ key: "balance", ok: missingBalance === 0, missing: missingBalance });
    const max = Math.max(0, Math.floor(Math.min(...rooms)));
    const missing = max >= min ? 0 : Math.max(0, Math.ceil(Math.max(...needs)));
    conditions.push({ key: "minimum", ok: max >= min, min, missing });
    return max;
  };

  let max: number;
  const split = payoutSplit(account);

  if (program === "bulenox_master") {
    const reserve = MASTER.reserve[size];
    const room = profit - reserve;
    // From the 4th payout: strictly less than 50% of the profit now on the account.
    const limit = count < 3 ? MASTER.cap[size] : Math.ceil(profit / 2) - 1;
    addDays(MASTER.days, null);
    addBestDay(MASTER.percent);
    max = addAmounts(
      MASTER.min,
      size + reserve + MASTER.min,
      [limit, room],
      [MASTER.min - room, count < 3 ? 0 : 2 * MASTER.min + 1 - profit],
    );
  } else if (program === "bulenox_momentum") {
    const room = profit - MOMENTUM.reserve[size];
    const min = MOMENTUM.min[size];
    addDays(MOMENTUM.days, MOMENTUM.dayMin[size]);
    if (count > 0) addGoal(MOMENTUM.laterGoal[size], cycleProfit);
    addBestDay(MOMENTUM.percent);
    max = addAmounts(
      min,
      MOMENTUM.minBalance[size],
      // A request cannot exceed the net profit of the current cycle.
      [MOMENTUM.cap[size][Math.min(count, 3)], room, cycleProfit],
      [min - room, min - cycleProfit],
    );
  } else if (program === "bulenox_fast_track") {
    // The balance must stay above the drawdown threshold, and only profit can be requested.
    const aboveThreshold = balance - snapshot.breachLevel - 1;
    const min = FAST_TRACK.min;
    if (count === 0) addGoal(FAST_TRACK.firstGoal[size], profit);
    else addGoal(FAST_TRACK.laterGoal[size], cycleProfit);
    addBestDay(FAST_TRACK.percent[Math.min(count, 2)]);
    max = addAmounts(
      min,
      size + min,
      [FAST_TRACK.cap[size][count < 3 ? 0 : 1], profit, aboveThreshold],
      [min - profit, min - aboveThreshold],
    );
  } else {
    // Unknown split: check the $1 minimum against the lowest one Vest sells.
    const min = Math.ceil(100 / (split ?? VEST_SPLITS[0]));
    max = addAmounts(min, size + min, [profit], [min - profit]);
  }

  // Vest has no best-day or day-count rule, so missing trades cannot fool it.
  const match = resolveBrokerMatch(account);
  const historyIncomplete = program !== "vest_funded" && match !== null && new Date(match.at).getTime() > since;
  const eligible = !historyIncomplete && conditions.every((c) => c.ok);
  const available = eligible ? max : 0;

  const inactiveDays = bulenoxInactiveDays(account, trades, tz, now);

  return {
    program,
    eligible,
    available,
    receive: split === null ? null : (available * split) / 100,
    conditions,
    historyIncomplete,
    inactiveDays,
  };
}
