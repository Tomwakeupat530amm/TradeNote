import type { Trade } from "@/store/useTradeStore";
import {
  calculateCleanEdgeComparison,
  calculateDayOfWeekPerformance,
  calculateExtendedStats,
  groupTradesByTradingDay,
  type TradingDayOptions,
  type WeekdayKey,
} from "@/lib/analyticsMath";
import { isRatedForR, rMultiple } from "@/lib/risk";
import { avgR as statsAvgR, countUnratedForR, winRate as statsWinRate } from "@/lib/stats";
import { UNRATED } from "@/lib/psychology";
import { OVERSIZED_LOSS_R, QUICK_REENTRY_MINUTES } from "@/lib/autoMistakes";
import { fallbackTimeZone, type ResetOverride } from "@/lib/tradingDay";

export const ALLOWED_EXIT_REASONS = [
  "Stop Loss",
  "Take Profit",
  "Self-requested",
  "Breakeven",
  "Liquidation",
] as const;

export type ExitReason = (typeof ALLOWED_EXIT_REASONS)[number];

const EXIT_REASON_RULES: ReadonlyArray<{ label: ExitReason; pattern: RegExp }> = [
  { label: "Stop Loss", pattern: /^stop\s*loss(?=$|[\s—–\-:(\[,./])/i },
  { label: "Take Profit", pattern: /^take\s*profit(?=$|[\s—–\-:(\[,./])/i },
  { label: "Self-requested", pattern: /^self[- ]?requested(?=$|[\s—–\-:(\[,./])/i },
  { label: "Breakeven", pattern: /^break\s*even(?=$|[\s—–\-:(\[,./])/i },
  { label: "Liquidation", pattern: /^liquidation(?=$|[\s—–\-:(\[,./])/i },
];

/**
 * Classifies trade `notes` strictly against allowlisted exit-reason prefixes.
 * Returns only an allowlisted enum label or `null` — never leaks arbitrary free-text notes.
 */
export function classifyExitReason(notes: string | null | undefined): ExitReason | null {
  if (typeof notes !== "string") return null;
  const trimmed = notes.trim();
  if (!trimmed) return null;
  for (const rule of EXIT_REASON_RULES) {
    if (rule.pattern.test(trimmed)) return rule.label;
  }
  return null;
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Number(value.toFixed(2));
  return rounded === 0 ? 0 : rounded;
}

export interface AccountRiskContext {
  initialBalance?: number;
  currentBalance?: number;
  maxDrawdown?: number;
  remainingBuffer?: number;
  profitTarget?: number;
  accountRisk1R?: number;
  maxTradesPerDay?: number;
}

export interface AccountCoachContext extends AccountRiskContext {
  name?: string;
  type?: string;
  drawdownMode?: string;
  tz?: string | null;
  resetOverride?: ResetOverride | null;
}

export interface AggregatedTradingHabits {
  accountName?: string;
  accountType?: string;
  drawdownMode?: string;
  accountContext?: AccountRiskContext;
  totalTrades: number;
  totalPnL: number;
  winRate: number;
  winsCount: number;
  lossesCount: number;
  averageR: number;
  /** Average R-multiple across winning rated trades (positive magnitude, e.g. 1.45 = +1.45R; 0 when none rated). */
  avgWinR: number;
  /**
   * Average loss magnitude in R across losing rated trades (positive magnitude matching
   * `calculateExtendedStats`, e.g. 1.12 = -1.12R average loss; 0 when none rated).
   */
  avgLossR: number;
  /** Mathematical expectancy in R per decisive trade: `(winRate * avgWinR) - (lossRate * avgLossR)`. */
  expectancyR: number;
  /** Rated winning trades (`pnl > 0`) with `0 < rMultiple < 0.3` (premature exits / tiny scalps). */
  smallWinsCount: number;
  /** Rated losing trades (`pnl < 0`) with `rMultiple < -1.2` (SL widening / risk overshoot). */
  oversizedLossesCount: number;
  /** Trades excluded from R statistics because they have no risk set. */
  unratedForR: number;
  sessionBreakdown: Record<string, { trades: number; pnl: number; winRate: number }>;
  mistakeCosts: Record<string, { count: number; totalLoss: number }>;
  revengeStreakLoss: number;
  revengeStreakCount: number;
  /** Trades entered <= 5 minutes after a losing trade (scalp/perps impulse re-entries). */
  quickRevengeCount: number;
  /** Cumulative dollar loss on trades entered <= 5 minutes after a losing trade. */
  quickRevengeLoss: number;
  maxConsecutiveLosses: number;
  maxTradesInSingleDay: number;
  greenDaysCount: number;
  redDaysCount: number;
  setupPerformance: Record<string, { count: number; winRate: number; pnl: number }>;
  assetPerformance: Record<string, { count: number; winRate: number; pnl: number }>;
  sidePerformance?: Record<string, { count: number; winRate: number; pnl: number }>;
  totalFees?: number;
  totalFunding?: number;
  /** Total execution fees divided by `accountContext.accountRisk1R` (when > 0). */
  feeInR?: number;
  cleanEdge?: {
    cleanPnl: number;
    cleanWinRate: number;
    mistakeImpactDollar: number;
    mistakeTradesCount: number;
  };
  weekdayBreakdown?: Partial<Record<WeekdayKey, { trades: number; pnl: number; winRate: number }>>;
  exitReasonBreakdown?: Partial<Record<ExitReason, { count: number; pnl: number; winRate: number }>>;
}

/**
 * Pre-processes and aggregates raw trade logs into a concise JSON payload (Level 1 Processing).
 * Eliminates noisy data and extracts psychological & execution leaks at 2-decimal precision.
 */
export function aggregateTradingHabits(
  trades: Trade[],
  accountOrName?: string | AccountCoachContext,
  tradingDayOptions?: Pick<TradingDayOptions, "tz" | "resetOverride">,
): AggregatedTradingHabits {
  const ctxObj = typeof accountOrName === "object" && accountOrName ? accountOrName : undefined;
  const accountName = typeof accountOrName === "string" ? accountOrName : ctxObj?.name;
  const accountType = ctxObj?.type;
  const drawdownMode = ctxObj?.drawdownMode;

  const accountContext: AccountRiskContext = {};
  if (ctxObj) {
    if (typeof ctxObj.initialBalance === "number" && Number.isFinite(ctxObj.initialBalance)) {
      accountContext.initialBalance = round2(ctxObj.initialBalance);
    }
    if (typeof ctxObj.currentBalance === "number" && Number.isFinite(ctxObj.currentBalance)) {
      accountContext.currentBalance = round2(ctxObj.currentBalance);
    }
    if (typeof ctxObj.maxDrawdown === "number" && Number.isFinite(ctxObj.maxDrawdown)) {
      accountContext.maxDrawdown = round2(ctxObj.maxDrawdown);
    }
    if (typeof ctxObj.remainingBuffer === "number" && Number.isFinite(ctxObj.remainingBuffer)) {
      accountContext.remainingBuffer = round2(ctxObj.remainingBuffer);
    }
    if (typeof ctxObj.profitTarget === "number" && Number.isFinite(ctxObj.profitTarget)) {
      accountContext.profitTarget = round2(ctxObj.profitTarget);
    }
    if (typeof ctxObj.accountRisk1R === "number" && Number.isFinite(ctxObj.accountRisk1R)) {
      accountContext.accountRisk1R = round2(ctxObj.accountRisk1R);
    }
    if (
      typeof ctxObj.maxTradesPerDay === "number" &&
      Number.isFinite(ctxObj.maxTradesPerDay) &&
      ctxObj.maxTradesPerDay >= 0
    ) {
      accountContext.maxTradesPerDay = Math.round(ctxObj.maxTradesPerDay);
    }
  }
  const hasAccountContext = Object.keys(accountContext).length > 0;

  const tz = tradingDayOptions?.tz || ctxObj?.tz || fallbackTimeZone();
  const resetOverride =
    tradingDayOptions?.resetOverride !== undefined ? tradingDayOptions.resetOverride : ctxObj?.resetOverride;

  const sortedTrades = [...trades].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  const totalTrades = sortedTrades.length;
  const wins = sortedTrades.filter((t) => t.pnl > 0);
  const losses = sortedTrades.filter((t) => t.pnl < 0);
  const totalPnL = sortedTrades.reduce((sum, t) => sum + t.pnl, 0);
  // P3: one win-rate definition (break-even excluded) and one avgR (unrated excluded) from @/lib/stats.
  const winRate = Math.round(statsWinRate(sortedTrades));

  // Average R & R-distribution over rated trades only; trades without risk are counted separately.
  const avgRValue = statsAvgR(sortedTrades);
  const averageR = avgRValue != null ? round2(avgRValue) : 0;
  const unratedForR = countUnratedForR(sortedTrades);
  const extendedStats = calculateExtendedStats(sortedTrades, accountContext.initialBalance);
  const avgWinR = round2(extendedStats.avgWinR);
  const avgLossR = round2(extendedStats.avgLossR);
  const expectancyR = round2(extendedStats.expectancyR);

  let smallWinsCount = 0;
  let oversizedLossesCount = 0;
  for (const t of sortedTrades) {
    if (!isRatedForR(t)) continue;
    const r = rMultiple(t.pnl, t.riskAmount);
    if (r === null) continue;
    if (t.pnl > 0 && r > 0 && r < 0.3) smallWinsCount += 1;
    if (t.pnl < 0 && r < OVERSIZED_LOSS_R) oversizedLossesCount += 1;
  }

  // 1. Session Breakdown
  const sessionMap: Record<string, { trades: number; pnl: number; items: Trade[] }> = {};
  sortedTrades.forEach((t) => {
    const sess = t.session || "New York";
    if (!sessionMap[sess]) sessionMap[sess] = { trades: 0, pnl: 0, items: [] };
    sessionMap[sess].trades += 1;
    sessionMap[sess].pnl += t.pnl;
    sessionMap[sess].items.push(t);
  });

  const sessionBreakdown: Record<string, { trades: number; pnl: number; winRate: number }> = {};
  Object.entries(sessionMap).forEach(([sess, data]) => {
    sessionBreakdown[sess] = {
      trades: data.trades,
      pnl: round2(data.pnl),
      winRate: Math.round(statsWinRate(data.items)),
    };
  });

  // 2. Mistake Costs
  const mistakeMap: Record<string, { count: number; totalLoss: number }> = {};
  sortedTrades.forEach((t) => {
    // P4: the UNRATED sentinel is not a mistake (no `Unrated` bucket; payload shape unchanged).
    if (t.mistake && t.mistake !== "None" && t.mistake !== UNRATED) {
      if (!mistakeMap[t.mistake]) mistakeMap[t.mistake] = { count: 0, totalLoss: 0 };
      mistakeMap[t.mistake].count += 1;
      if (t.pnl < 0) {
        mistakeMap[t.mistake].totalLoss += Math.abs(t.pnl);
      }
    }
  });
  const mistakeCosts: Record<string, { count: number; totalLoss: number }> = {};
  Object.entries(mistakeMap).forEach(([tag, data]) => {
    mistakeCosts[tag] = {
      count: data.count,
      totalLoss: round2(data.totalLoss),
    };
  });

  // 3. Revenge / Tilt Streak Detector (<= 60m legacy + <= 5m scalp/perps impulse burst)
  let revengeStreakLoss = 0;
  let revengeStreakCount = 0;
  let quickRevengeLoss = 0;
  let quickRevengeCount = 0;
  for (let i = 1; i < sortedTrades.length; i++) {
    const prevTrade = sortedTrades[i - 1];
    const currTrade = sortedTrades[i];

    if (prevTrade.pnl < 0) {
      const timeDiffMinutes =
        (new Date(currTrade.date).getTime() - new Date(prevTrade.date).getTime()) / (1000 * 60);
      if (timeDiffMinutes >= 0 && timeDiffMinutes <= 60) {
        revengeStreakCount += 1;
        if (currTrade.pnl < 0) {
          revengeStreakLoss += Math.abs(currTrade.pnl);
        }
      }
      if (timeDiffMinutes >= 0 && timeDiffMinutes <= QUICK_REENTRY_MINUTES) {
        quickRevengeCount += 1;
        if (currTrade.pnl < 0) {
          quickRevengeLoss += Math.abs(currTrade.pnl);
        }
      }
    }
  }

  // Consecutive loss streak (based on realized PnL < 0 for consistency with winsCount/lossesCount)
  let maxConsecutiveLosses = 0;
  let curLosses = 0;
  for (const t of sortedTrades) {
    if (t.pnl < 0) {
      curLosses += 1;
      if (curLosses > maxConsecutiveLosses) maxConsecutiveLosses = curLosses;
    } else {
      curLosses = 0;
    }
  }

  // Trading-day summary (grouped by tradingDayKey)
  const groupedByDay = groupTradesByTradingDay(sortedTrades, tz, resetOverride);
  let maxTradesInSingleDay = 0;
  let greenDaysCount = 0;
  let redDaysCount = 0;
  for (const day of Object.values(groupedByDay)) {
    if (day.count > maxTradesInSingleDay) maxTradesInSingleDay = day.count;
    if (day.pnl > 0) greenDaysCount += 1;
    else if (day.pnl < 0) redDaysCount += 1;
  }

  // 4. Setup Performance (omitted when every trade is UNRATED)
  const setupMap: Record<string, { count: number; items: Trade[]; pnl: number }> = {};
  sortedTrades.forEach((t) => {
    const s = t.setup || "Other";
    if (s === UNRATED) return; // unrated setup is not a setup bucket
    if (!setupMap[s]) setupMap[s] = { count: 0, items: [], pnl: 0 };
    setupMap[s].count += 1;
    setupMap[s].pnl += t.pnl;
    setupMap[s].items.push(t);
  });

  const setupPerformance: Record<string, { count: number; winRate: number; pnl: number }> = {};
  Object.entries(setupMap).forEach(([s, data]) => {
    setupPerformance[s] = {
      count: data.count,
      winRate: Math.round(statsWinRate(data.items)),
      pnl: round2(data.pnl),
    };
  });

  // 5. Asset Performance (per traded instrument across Perps, Futures, Forex/CFD)
  const assetMap: Record<string, { count: number; items: Trade[]; pnl: number }> = {};
  sortedTrades.forEach((t) => {
    const a = t.asset || "Unknown";
    if (!assetMap[a]) assetMap[a] = { count: 0, items: [], pnl: 0 };
    assetMap[a].count += 1;
    assetMap[a].pnl += t.pnl;
    assetMap[a].items.push(t);
  });

  const assetPerformance: Record<string, { count: number; winRate: number; pnl: number }> = {};
  Object.entries(assetMap).forEach(([a, data]) => {
    assetPerformance[a] = {
      count: data.count,
      winRate: Math.round(statsWinRate(data.items)),
      pnl: round2(data.pnl),
    };
  });

  // 6. Side Performance (Long vs Short; legacy trades with side=null excluded)
  const sideMap: Record<string, { count: number; items: Trade[]; pnl: number }> = {};
  sortedTrades.forEach((t) => {
    if (t.side !== "Long" && t.side !== "Short") return;
    if (!sideMap[t.side]) sideMap[t.side] = { count: 0, items: [], pnl: 0 };
    sideMap[t.side].count += 1;
    sideMap[t.side].pnl += t.pnl;
    sideMap[t.side].items.push(t);
  });

  const sidePerformance: Record<string, { count: number; winRate: number; pnl: number }> = {};
  Object.entries(sideMap).forEach(([s, data]) => {
    sidePerformance[s] = {
      count: data.count,
      winRate: Math.round(statsWinRate(data.items)),
      pnl: round2(data.pnl),
    };
  });

  // 7. Execution fees & funding totals (+ feeInR when account 1R is known)
  let totalFees = 0;
  let totalFunding = 0;
  for (const t of sortedTrades) {
    if (typeof t.fee === "number" && Number.isFinite(t.fee)) totalFees += t.fee;
    if (typeof t.funding === "number" && Number.isFinite(t.funding)) totalFunding += t.funding;
  }
  const roundedFees = round2(totalFees);
  const roundedFunding = round2(totalFunding);
  const feeInR =
    accountContext.accountRisk1R && accountContext.accountRisk1R > 0
      ? round2(Math.max(0, totalFees) / accountContext.accountRisk1R)
      : undefined;

  // 8. Clean Edge Comparison
  const cleanEdgeSummary =
    totalTrades > 0
      ? (() => {
          const ce = calculateCleanEdgeComparison(sortedTrades);
          return {
            cleanPnl: round2(ce.cleanPnl),
            cleanWinRate: ce.cleanWinRate,
            mistakeImpactDollar: round2(ce.mistakeImpactDollar),
            mistakeTradesCount: ce.mistakeTradesCount,
          };
        })()
      : undefined;

  // 9. Weekday Breakdown (only include days with trades > 0)
  const weekdayBreakdown: Partial<Record<WeekdayKey, { trades: number; pnl: number; winRate: number }>> = {};
  for (const day of calculateDayOfWeekPerformance(sortedTrades, { tz, resetOverride })) {
    if (day.tradeCount > 0) {
      weekdayBreakdown[day.dayKey] = {
        trades: day.tradeCount,
        pnl: round2(day.netPnl),
        winRate: day.winRate,
      };
    }
  }

  // 10. Allowlisted Exit-Reason Breakdown (strictly classified from notes prefix; never leaks raw notes)
  const exitMap: Partial<Record<ExitReason, { count: number; pnl: number; items: Trade[] }>> = {};
  for (const t of sortedTrades) {
    const reason = classifyExitReason(t.notes);
    if (!reason) continue;
    const bucket = exitMap[reason] ?? { count: 0, pnl: 0, items: [] };
    bucket.count += 1;
    bucket.pnl += t.pnl;
    bucket.items.push(t);
    exitMap[reason] = bucket;
  }
  const exitReasonBreakdown: Partial<Record<ExitReason, { count: number; pnl: number; winRate: number }>> = {};
  for (const reason of ALLOWED_EXIT_REASONS) {
    const bucket = exitMap[reason];
    if (bucket) {
      exitReasonBreakdown[reason] = {
        count: bucket.count,
        pnl: round2(bucket.pnl),
        winRate: Math.round(statsWinRate(bucket.items)),
      };
    }
  }

  return {
    ...(accountName ? { accountName } : {}),
    ...(accountType ? { accountType } : {}),
    ...(drawdownMode ? { drawdownMode } : {}),
    ...(hasAccountContext ? { accountContext } : {}),
    totalTrades,
    totalPnL: round2(totalPnL),
    winRate,
    winsCount: wins.length,
    lossesCount: losses.length,
    averageR,
    avgWinR,
    avgLossR,
    expectancyR,
    smallWinsCount,
    oversizedLossesCount,
    unratedForR,
    sessionBreakdown,
    mistakeCosts,
    revengeStreakLoss: round2(revengeStreakLoss),
    revengeStreakCount,
    quickRevengeCount,
    quickRevengeLoss: round2(quickRevengeLoss),
    maxConsecutiveLosses,
    maxTradesInSingleDay,
    greenDaysCount,
    redDaysCount,
    setupPerformance,
    assetPerformance,
    ...(Object.keys(sidePerformance).length > 0 ? { sidePerformance } : {}),
    totalFees: roundedFees,
    totalFunding: roundedFunding,
    ...(feeInR !== undefined ? { feeInR } : {}),
    ...(cleanEdgeSummary ? { cleanEdge: cleanEdgeSummary } : {}),
    ...(Object.keys(weekdayBreakdown).length > 0 ? { weekdayBreakdown } : {}),
    ...(Object.keys(exitReasonBreakdown).length > 0 ? { exitReasonBreakdown } : {}),
  };
}
