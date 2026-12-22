import type { Account, BrokerMatch, DrawdownMode, TrailingLockMode, DailyLossBasis } from "@/store/useAccountStore";
import { calculateAccount1RRisk, calculateRemainingBullets } from "@/lib/riskEngine";
import { nowTradingDayKey, tradingDayKey, type ResetOverride } from "@/lib/tradingDay";

/**
 * Prop-firm risk math (hardening P3, B4; extended in Batch 1 for multi-firm rules).
 * Intraday HWM / trailing drawdown / live bullets without payouts or trailing lock are bit-identical
 * to the pre-P3 dashboard code (pinned by `propRisk-intraday-characterization.test.ts`).
 * Supports Static, End of Day, and Intraday modes, trailing lock floors, chronological payouts,
 * and post-payout consistency resets.
 */

export type { DrawdownMode, TrailingLockMode, DailyLossBasis };

export const DEFAULT_DRAWDOWN_MODE: DrawdownMode = "Intraday";
export const DEFAULT_TRAILING_LOCK_MODE: TrailingLockMode = "none";
export const DEFAULT_TRAILING_LOCK_OFFSET = 100;
export const DEFAULT_DAILY_LOSS_BASIS: DailyLossBasis = "initial_balance";

export interface PropRiskTrade {
  accountId: string;
  pnl: number;
  date: string;
}

export interface PropRiskPayout {
  id: string;
  accountId: string;
  amount: number;
  date: string;
  note?: string;
}

export interface PropRiskOptions {
  tz: string;
  /** undefined = read `resetTime`/`resetTz` from account.rules; null = no override */
  override?: ResetOverride | null;
  now?: Date;
  payouts?: readonly PropRiskPayout[];
}

export interface PropRiskSnapshot {
  drawdownMode: DrawdownMode;
  totalPnL: number;
  tradingPnL: number;
  totalPayouts: number;
  currentBalance: number;
  highWaterMark: number;
  currentDrawdown: number;
  breachLevel: number;
  bufferRemaining: number;
  riskDollar: number;
  liveBullets: number;
  drawdownPercentage: number;
  isTrailingLocked: boolean;
}

export interface ConsistencyResult {
  hasRule: boolean;
  limit: number;
  maxDailyProfit: number;
  maxDailyProfitDate: string;
  currentConsistency: number;
  isViolated: boolean;
  sincePayoutDate: string | null;
}

export function resolveDrawdownMode(account: Account | null | undefined): DrawdownMode {
  return account?.rules?.drawdownMode || DEFAULT_DRAWDOWN_MODE;
}

export function resolveTrailingLockMode(account: Account | null | undefined): TrailingLockMode {
  return account?.rules?.trailingLockMode || DEFAULT_TRAILING_LOCK_MODE;
}

export function resolveTrailingLockOffset(account: Account | null | undefined): number {
  const mode = resolveTrailingLockMode(account);
  if (mode !== "starting_balance_plus") return 0;
  const raw = account?.rules?.trailingLockOffset;
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_TRAILING_LOCK_OFFSET;
}

export function resolveDailyLossBasis(account: Account | null | undefined): DailyLossBasis {
  return account?.rules?.dailyLossBasis || DEFAULT_DAILY_LOSS_BASIS;
}

/** Per-account reset override stored in `accounts.rules` JSONB (`resetTime`, `resetTz`), if any. */
export function accountResetOverride(account: Account | null | undefined): ResetOverride | null {
  const rules = account?.rules as (Account["rules"] & ResetOverride) | undefined;
  if (!rules) return null;
  const resetTime = typeof rules.resetTime === "string" && rules.resetTime.trim() !== "" ? rules.resetTime : null;
  const resetTz = typeof rules.resetTz === "string" && rules.resetTz.trim() !== "" ? rules.resetTz : null;
  return resetTime || resetTz ? { resetTime, resetTz } : null;
}

/**
 * The broker match as it applies to this account: only usable numbers, and no threshold on a Static
 * account (it never moves). null = nothing to apply.
 */
export function resolveBrokerMatch(account: Account | null | undefined): BrokerMatch | null {
  const match = account?.rules?.brokerMatch;
  if (!match || !Number.isFinite(new Date(match.at).getTime())) return null;
  const positive = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : undefined);
  const balance = positive(match.balance);
  const threshold = resolveDrawdownMode(account) === "Static" ? undefined : positive(match.threshold);
  return balance === undefined && threshold === undefined ? null : { at: match.at, balance, threshold };
}

function tradesOf<T extends PropRiskTrade>(trades: readonly T[], account: Account): T[] {
  return trades.filter((t) => t.accountId === account.id);
}

function payoutsOf<T extends PropRiskPayout>(payouts: readonly T[] | undefined, account: Account): T[] {
  if (!payouts || payouts.length === 0) return [];
  return payouts.filter(
    (p) => p.accountId === account.id && typeof p.amount === "number" && Number.isFinite(p.amount) && p.amount > 0,
  );
}

interface TimelineEvent {
  delta: number;
  date: string;
  time: number;
}

/**
 * Merge trades and payouts oldest-to-newest. Array.prototype.sort is stable, preserving input order on ties.
 * A matched broker balance is one extra step at `at` that moves the running balance onto it, so
 * everything up to `at` is not counted again.
 */
function chronologicalEvents(
  trades: readonly PropRiskTrade[],
  payouts: readonly PropRiskPayout[],
  account: Account,
): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  for (const t of trades) {
    events.push({ delta: t.pnl, date: t.date, time: new Date(t.date).getTime() });
  }
  for (const p of payouts) {
    events.push({ delta: -p.amount, date: p.date, time: new Date(p.date).getTime() });
  }
  const match = resolveBrokerMatch(account);
  if (match?.balance !== undefined) {
    const time = new Date(match.at).getTime();
    const before = events.reduce((sum, ev) => (ev.time <= time ? sum + ev.delta : sum), account.initialBalance);
    events.push({ delta: match.balance - before, date: match.at, time });
  }
  events.sort((a, b) => a.time - b.time);
  return events;
}

function resolveOverride(account: Account, override: ResetOverride | null | undefined): ResetOverride | null {
  return override === undefined ? accountResetOverride(account) : override;
}

export function computeHighWaterMark(
  trades: readonly PropRiskTrade[],
  account: Account,
  mode: DrawdownMode,
  tz: string,
  override?: ResetOverride | null,
  now: Date = new Date(),
  payouts?: readonly PropRiskPayout[],
): number {
  let highWaterMark = account.initialBalance;
  if (mode === "Static") {
    return highWaterMark;
  }

  let events = chronologicalEvents(tradesOf(trades, account), payoutsOf(payouts, account), account);
  // A typed threshold already reflects the peak up to `at`, so the replay starts there: earlier
  // (possibly partial) history must not raise it again.
  let startBalance = account.initialBalance;
  const match = resolveBrokerMatch(account);
  if (match?.threshold !== undefined) {
    const time = new Date(match.at).getTime();
    // Equals the matched balance when one was typed.
    startBalance = events.reduce((sum, ev) => (ev.time <= time ? sum + ev.delta : sum), startBalance);
    events = [{ delta: 0, date: match.at, time }, ...events.filter((ev) => ev.time > time)];
  }

  if (mode === "End of Day") {
    const ov = resolveOverride(account, override);
    const byDay = new Map<string, number>();
    for (const ev of events) {
      const dayKey = tradingDayKey(ev.date, tz, ov);
      byDay.set(dayKey, (byDay.get(dayKey) || 0) + ev.delta);
    }
    const todayKey = nowTradingDayKey(tz, ov, now);
    const sortedDayKeys = Array.from(byDay.keys()).sort();
    let runningEodBalance = startBalance;
    for (const dayKey of sortedDayKeys) {
      runningEodBalance += byDay.get(dayKey)!;
      // HWM ratchets only on closed trading days
      if (dayKey !== todayKey && runningEodBalance > highWaterMark) {
        highWaterMark = runningEodBalance;
      }
    }
  } else {
    let runningIntradayBalance = startBalance;
    for (const ev of events) {
      runningIntradayBalance += ev.delta;
      if (runningIntradayBalance > highWaterMark) {
        highWaterMark = runningIntradayBalance;
      }
    }
  }
  return highWaterMark;
}

export function computePropRiskSnapshot(
  trades: readonly PropRiskTrade[],
  account: Account,
  options: PropRiskOptions,
): PropRiskSnapshot {
  const accountTrades = tradesOf(trades, account);
  const accountPayouts = payoutsOf(options.payouts, account);
  const drawdownMode = resolveDrawdownMode(account);
  const tradingPnL = accountTrades.reduce((acc, trade) => acc + trade.pnl, 0);
  const totalPayouts = accountPayouts.reduce((acc, payout) => acc + payout.amount, 0);
  const currentBalance = chronologicalEvents(accountTrades, accountPayouts, account).reduce(
    (balance, ev) => balance + ev.delta,
    account.initialBalance,
  );

  const maxDrawdownLimit = account.rules.trailingMaxDrawdown;
  const highWaterMark = computeHighWaterMark(
    accountTrades,
    account,
    drawdownMode,
    options.tz,
    options.override,
    options.now ?? new Date(),
    accountPayouts,
  );

  let isTrailingLocked = false;
  let breachLevel: number;

  if (drawdownMode === "Static") {
    breachLevel = account.initialBalance - maxDrawdownLimit;
  } else {
    const rawBreachLevel = highWaterMark - maxDrawdownLimit;
    const lockMode = resolveTrailingLockMode(account);
    if (lockMode !== "none" && maxDrawdownLimit > 0) {
      const lockFloor = account.initialBalance + resolveTrailingLockOffset(account);
      if (rawBreachLevel >= lockFloor) {
        isTrailingLocked = true;
        breachLevel = lockFloor;
      } else {
        breachLevel = rawBreachLevel;
      }
    } else {
      breachLevel = rawBreachLevel;
    }
  }

  // The broker's threshold only ever tightens: it also counts open profit, which the app never sees.
  const matchedThreshold = resolveBrokerMatch(account)?.threshold;
  let matchedPeak: number | undefined;
  if (matchedThreshold !== undefined && matchedThreshold > breachLevel) {
    // The peak that implies this threshold, capped at the lock floor like the lock rule.
    const lockFloor = account.initialBalance + resolveTrailingLockOffset(account);
    const capped = resolveTrailingLockMode(account) === "none" ? matchedThreshold : Math.min(matchedThreshold, lockFloor);
    matchedPeak = capped + maxDrawdownLimit;
    breachLevel = matchedThreshold;
    isTrailingLocked =
      resolveTrailingLockMode(account) !== "none" &&
      breachLevel >= account.initialBalance + resolveTrailingLockOffset(account);
  }

  // Reference ceiling above breachLevel (equals initialBalance for Static, HWM when unlocked,
  // and lockFloor + maxDrawdownLimit when trailing floor is locked).
  const effectivePeak = breachLevel + maxDrawdownLimit;
  const currentDrawdown = Math.max(0, effectivePeak - currentBalance);
  const bufferRemaining = Math.max(0, currentBalance - breachLevel);

  const riskDollar = calculateAccount1RRisk(account).riskDollar;
  const liveBullets = calculateRemainingBullets(bufferRemaining, riskDollar);

  const drawdownPercentage = maxDrawdownLimit && maxDrawdownLimit > 0
    ? (currentDrawdown / maxDrawdownLimit) * 100
    : 0;

  return {
    drawdownMode,
    totalPnL: tradingPnL,
    tradingPnL,
    totalPayouts,
    currentBalance,
    highWaterMark: matchedPeak ?? highWaterMark,
    currentDrawdown,
    breachLevel,
    bufferRemaining,
    riskDollar,
    liveBullets,
    drawdownPercentage,
    isTrailingLocked,
  };
}

export function computeLiveBullets(
  trades: readonly PropRiskTrade[],
  account: Account,
  options: PropRiskOptions,
): number {
  return computePropRiskSnapshot(trades, account, options).liveBullets;
}

/** Max single trading-day profit / total profit; days keyed by the user-tz trading day for every mode. */
export function computeConsistency(
  trades: readonly PropRiskTrade[],
  account: Account,
  tz: string,
  override?: ResetOverride | null,
  payouts?: readonly PropRiskPayout[],
): ConsistencyResult {
  const accountTrades = tradesOf(trades, account);
  const ov = resolveOverride(account, override);

  let effectiveTrades = accountTrades;
  let sincePayoutDate: string | null = null;

  if (account.rules.consistencyResetOnPayout) {
    const accountPayouts = payoutsOf(payouts, account);
    let latestTime = -Infinity;
    let latestDate: string | null = null;
    for (const p of accountPayouts) {
      const ts = new Date(p.date).getTime();
      if (Number.isFinite(ts) && ts > latestTime) {
        latestTime = ts;
        latestDate = p.date;
      }
    }
    if (latestDate !== null) {
      sincePayoutDate = latestDate;
      effectiveTrades = accountTrades.filter((t) => new Date(t.date).getTime() > latestTime);
    }
  }

  const totalPnL = effectiveTrades.reduce((acc, trade) => acc + trade.pnl, 0);

  const byDay = new Map<string, number>();
  for (const trade of effectiveTrades) {
    const key = tradingDayKey(trade.date, tz, ov);
    byDay.set(key, (byDay.get(key) || 0) + trade.pnl);
  }

  let maxDailyProfit = 0;
  let maxDailyProfitDate = "";
  byDay.forEach((pnl, date) => {
    if (pnl > maxDailyProfit) {
      maxDailyProfit = pnl;
      maxDailyProfitDate = date;
    }
  });

  const limit = account.rules.consistencyPercent || 0;
  const hasRule = Boolean(account.rules.consistencyPercent && account.rules.consistencyPercent > 0);
  const currentConsistency = totalPnL > 0 ? (maxDailyProfit / totalPnL) * 100 : 0;
  const isViolated = hasRule && currentConsistency > limit && totalPnL > 0;

  return { hasRule, limit, maxDailyProfit, maxDailyProfitDate, currentConsistency, isViolated, sincePayoutDate };
}
