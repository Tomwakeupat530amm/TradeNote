/**
 * Pure Dashboard Pro calculation helpers:
 * - Consistency actionable guidance (safe today headroom / profit needed to clear violation)
 * - Trading-day reset countdown (DST-aware via tradingDay.ts)
 * - Profit target / Funded cushion progress (USD & R)
 */
import type { Account } from "@/store/useAccountStore";
import type { ConsistencyResult, PropRiskTrade } from "@/lib/propRisk";
import { parseResetTime, resolveZone, tradingDayKey, type ResetOverride } from "@/lib/tradingDay";

export type ConsistencyGuidanceStatus = "no_rule" | "not_in_profit" | "safe" | "violated";

export interface ConsistencyGuidance {
  applicable: boolean;
  status: ConsistencyGuidanceStatus;
  totalProfit: number;
  todayProfit: number;
  /** Max additional profit allowed today without breaching consistency limit (when status === "safe"). */
  safeTodayHeadroom: number | null;
  /** Additional profit needed on other trading days to bring consistency <= limit% (when status === "violated"). */
  profitNeededToClear: number | null;
  limit: number;
}

export interface ResetCountdown {
  hours: number;
  minutes: number;
  totalMinutes: number;
  /** Reset wall-clock time as "HH:mm". */
  resetLabel: string;
  /** Resolved IANA timezone used for the reset boundary. */
  zone: string;
}

export type AccountKind = "personal" | "challenge" | "funded";

export interface TargetProgress {
  accountKind: AccountKind;
  isPersonal: boolean;
  isChallenge: boolean;
  isFunded: boolean;
  profitTarget: number | null;
  remainingDollar: number | null;
  remainingR: number | null;
  /** Progress percentage clamped to [0, 100]. */
  percent: number;
  passed: boolean;
  surplus: number;
  /** tradingPnL - totalPayouts (live payout cushion above initialBalance). */
  netCushion: number;
}

export const BULENOX_FLAT_WINDOW_MINUTES = 120;
const BULENOX_FLAT_TZ = "America/Chicago";
const BULENOX_FLAT_CUTOFF_SECONDS = (15 * 60 + 59) * 60; // 15:59:00 CT

let chicagoTimeFormatter: Intl.DateTimeFormat | null = null;
function getChicagoTimeFormatter(): Intl.DateTimeFormat {
  if (!chicagoTimeFormatter) {
    chicagoTimeFormatter = new Intl.DateTimeFormat("en-US", {
      timeZone: BULENOX_FLAT_TZ,
      weekday: "short",
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  }
  return chicagoTimeFormatter;
}

/** True when the account belongs to Bulenox (Qualification or Master/Funded). */
export function isBulenoxAccount(
  account: Pick<Account, "name" | "type" | "rules"> | null | undefined,
): boolean {
  if (!account) return false;
  if (account.rules?.payoutProgram?.startsWith("bulenox")) return true;
  return /\bbulenox\b/i.test(`${account.name ?? ""} ${account.type ?? ""}`);
}

/**
 * Minutes remaining until Bulenox's 15:59 CT weekday forced-flat cutoff (America/Chicago, DST-aware).
 * Returns null on weekends, after 15:59 CT, or when more than 120 minutes away.
 */
export function minutesUntilBulenoxFlat(now: Date = new Date()): number | null {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) return null;
  const parts = getChicagoTimeFormatter().formatToParts(now);
  const weekday = parts.find((p) => p.type === "weekday")?.value;
  if (!weekday || weekday === "Sat" || weekday === "Sun") return null;

  const hour = Number(parts.find((p) => p.type === "hour")?.value) % 24;
  const minute = Number(parts.find((p) => p.type === "minute")?.value);
  const second = Number(parts.find((p) => p.type === "second")?.value);
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || !Number.isFinite(second)) return null;

  const nowSeconds = hour * 3600 + minute * 60 + second;
  const diffMs = (BULENOX_FLAT_CUTOFF_SECONDS - nowSeconds) * 1000 - now.getMilliseconds();
  if (diffMs < 0) return null;

  const remainingMinutes = Math.ceil(diffMs / 60_000);
  if (remainingMinutes > BULENOX_FLAT_WINDOW_MINUTES) return null;
  return remainingMinutes;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Computes actionable consistency guidance for the active account's current consistency window:
 * - When not violated and in profit: max additional profit safely earnable TODAY (`safeTodayHeadroom`)
 *   such that `(todayProfit + x) / (totalProfit + x) <= limit / 100`.
 * - When violated: profit needed across other trading days (`profitNeededToClear`)
 *   such that `maxDailyProfit / (totalProfit + y) <= limit / 100`.
 * Respects `consistency.sincePayoutDate` when `consistencyResetOnPayout` is enabled.
 */
export function computeConsistencyGuidance(
  consistency: ConsistencyResult | null | undefined,
  accountTrades: readonly PropRiskTrade[],
  tz: string,
  override?: ResetOverride | null,
  now: Date = new Date(),
): ConsistencyGuidance {
  if (!consistency || !consistency.hasRule || consistency.limit <= 0 || consistency.limit >= 100) {
    return {
      applicable: false,
      status: "no_rule",
      totalProfit: 0,
      todayProfit: 0,
      safeTodayHeadroom: null,
      profitNeededToClear: null,
      limit: consistency?.limit ?? 0,
    };
  }

  let effectiveTrades = accountTrades;
  if (consistency.sincePayoutDate) {
    const cutoff = new Date(consistency.sincePayoutDate).getTime();
    if (Number.isFinite(cutoff)) {
      effectiveTrades = accountTrades.filter((t) => new Date(t.date).getTime() > cutoff);
    }
  }

  const todayKey = tradingDayKey(now, tz, override);
  let totalProfit = 0;
  let todayProfit = 0;
  for (const trade of effectiveTrades) {
    totalProfit += trade.pnl;
    if (tradingDayKey(trade.date, tz, override) === todayKey) {
      todayProfit += trade.pnl;
    }
  }

  if (totalProfit <= 0) {
    return {
      applicable: true,
      status: "not_in_profit",
      totalProfit,
      todayProfit,
      safeTodayHeadroom: null,
      profitNeededToClear: null,
      limit: consistency.limit,
    };
  }

  const limitRatio = consistency.limit / 100;

  if (consistency.isViolated) {
    const profitNeededToClear = Math.max(0, consistency.maxDailyProfit / limitRatio - totalProfit);
    return {
      applicable: true,
      status: "violated",
      totalProfit,
      todayProfit,
      safeTodayHeadroom: null,
      profitNeededToClear,
      limit: consistency.limit,
    };
  }

  const safeTodayHeadroom = Math.max(0, (limitRatio * totalProfit - todayProfit) / (1 - limitRatio));
  return {
    applicable: true,
    status: "safe",
    totalProfit,
    todayProfit,
    safeTodayHeadroom,
    profitNeededToClear: null,
    limit: consistency.limit,
  };
}

/**
 * Computes exact hours and minutes until the next trading-day reset boundary.
 * Uses `resolveZone`, `parseResetTime`, and `tradingDayKey` so all IANA zones and DST transitions
 * (23h spring-forward, 25h fall-back, half-hour offsets) match trading-day bucketing exactly.
 */
export function computeResetCountdown(
  tz: string,
  resetOverride?: ResetOverride | null,
  now: Date = new Date(),
): ResetCountdown {
  const zone = resolveZone(resetOverride?.resetTz, tz);
  const resetMinutes = parseResetTime(resetOverride?.resetTime);
  const resetLabel = `${pad2(Math.floor(resetMinutes / 60))}:${pad2(resetMinutes % 60)}`;
  const effectiveOverride: ResetOverride = { resetTime: resetLabel, resetTz: zone };

  const nowMs = now.getTime();
  const baseMin = Math.floor(nowMs / 60_000);
  const currentKey = tradingDayKey(nowMs, zone, effectiveOverride);

  // Step forward in 30-minute increments (up to 27h) to bracket the first key change.
  const STEP_MIN = 30;
  const MAX_STEPS = 54; // 27 hours covers 25h DST fall-back days comfortably
  let loMin = baseMin;
  let hiMin = baseMin + 24 * 60;

  for (let step = 1; step <= MAX_STEPS; step++) {
    const candidateMin = baseMin + step * STEP_MIN;
    if (tradingDayKey(candidateMin * 60_000, zone, effectiveOverride) !== currentKey) {
      loMin = candidateMin - STEP_MIN;
      hiMin = candidateMin;
      break;
    }
  }

  // Binary search to the exact minute boundary where tradingDayKey flips.
  while (loMin + 1 < hiMin) {
    const mid = Math.floor((loMin + hiMin) / 2);
    if (tradingDayKey(mid * 60_000, zone, effectiveOverride) === currentKey) {
      loMin = mid;
    } else {
      hiMin = mid;
    }
  }

  const resetMs = hiMin * 60_000;
  const totalMinutes = Math.max(0, Math.ceil((resetMs - nowMs) / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  return { hours, minutes, totalMinutes, resetLabel, zone };
}

/**
 * Classifies an account (Personal vs Funded vs Challenge/Evaluation) and computes
 * actionable profit-target remaining dollars, remaining R, completion percent, and surplus.
 */
export function computeTargetProgress(
  account: Pick<Account, "type" | "rules">,
  tradingPnL: number,
  totalPayouts: number,
  oneR: number,
): TargetProgress {
  const lower = (account.type || "").toLowerCase();
  const isPersonal = lower.includes("personal");
  const isFunded = !isPersonal && lower.includes("funded");
  const isChallenge = !isPersonal && !isFunded && (
    lower.includes("challenge") ||
    lower.includes("evaluation") ||
    lower.includes("combine") ||
    lower.includes("eval")
  );
  const accountKind: AccountKind = isPersonal ? "personal" : isFunded ? "funded" : "challenge";

  const rawTarget = account.rules?.profitTarget;
  const profitTarget = typeof rawTarget === "number" && Number.isFinite(rawTarget) && rawTarget > 0 ? rawTarget : null;

  const remainingDollar = profitTarget !== null ? Math.max(0, profitTarget - tradingPnL) : null;
  const remainingR = remainingDollar !== null && oneR > 0 ? remainingDollar / oneR : null;
  const percent = profitTarget !== null
    ? Math.min(100, Math.max(0, (Math.max(0, tradingPnL) / profitTarget) * 100))
    : 0;
  const passed = profitTarget !== null && tradingPnL >= profitTarget;
  const surplus = profitTarget !== null ? Math.max(0, tradingPnL - profitTarget) : 0;
  const netCushion = tradingPnL - totalPayouts;

  return {
    accountKind,
    isPersonal,
    isChallenge,
    isFunded,
    profitTarget,
    remainingDollar,
    remainingR,
    percent,
    passed,
    surplus,
    netCushion,
  };
}
