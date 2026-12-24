import type { Trade } from "@/store/useTradeStore";
import { isRatedForR, rMultiple } from "@/lib/risk";
import { rootSymbol } from "@/lib/csvImport/duplicates";
import { avgR as statsAvgR, profitFactor as statsProfitFactor, winRate as statsWinRate } from "@/lib/stats";
import { UNRATED } from "@/lib/psychology";
import { fallbackTimeZone, tradingDayKey, type ResetOverride } from "@/lib/tradingDay";
import { format, parseISO } from "date-fns";

export interface HistoricalDrawdown {
  dollar: number;
  percent: number;
}

export interface AnalyticsExtendedStats {
  profitFactor: number;
  isProfitFactorInfinite: boolean;
  avgR: number;
  avgWinR: number;
  avgLossR: number;
  tradesWithR: number;
  maxConsecutiveWins: number;
  maxConsecutiveLosses: number;
  currentStreak: {
    type: "Win" | "Loss" | "None";
    count: number;
  };
  expectancyDollar: number;
  expectancyR: number;
  grossProfit: number;
  grossLoss: number;
  maxWinTrade: number;
  maxLossTrade: number;
  maxHistoricalDrawdown: HistoricalDrawdown;
}

export interface DrawdownPoint {
  date: string;
  formattedDate: string;
  equity: number;
  peak: number;
  drawdownDollar: number;
  drawdownPercent: number;
  underwaterPercent: number;
}

export interface DailyPnLPoint {
  date: string;
  formattedDate: string;
  pnl: number;
  tradeCount: number;
  wins: number;
  losses: number;
}

export interface MistakeLeakageItem {
  mistake: string;
  totalLoss: number;
  lossCount: number;
  totalCount: number;
  winCount: number;
  winRate: number;
  netPnl: number;
}

export interface MistakeLeakageResult {
  leakageList: MistakeLeakageItem[];
  totalLeaked: number;
  costliestMistake: string | null;
}

export interface EmotionGroupPerformance {
  totalTrades: number;
  winRate: number;
  netPnl: number;
  wins: number;
  losses: number;
}

export interface EmotionDisciplineComparison {
  calm: EmotionGroupPerformance;
  emotional: EmotionGroupPerformance;
  /** P4: trades without a rated emotion (UNRATED / empty), excluded from both groups. */
  unratedCount: number;
}

/**
 * Calculates deep analytics metrics including Profit Factor, R-Multiple averages,
 * Streaks, Mathematical Expectancy, Max Win/Loss, and Max Historical Drawdown.
 */
export function calculateExtendedStats(trades: Trade[], initialBalance?: number): AnalyticsExtendedStats {
  if (!trades || trades.length === 0) {
    return {
      profitFactor: 0,
      isProfitFactorInfinite: false,
      avgR: 0,
      avgWinR: 0,
      avgLossR: 0,
      tradesWithR: 0,
      maxConsecutiveWins: 0,
      maxConsecutiveLosses: 0,
      currentStreak: { type: "None", count: 0 },
      expectancyDollar: 0,
      expectancyR: 0,
      grossProfit: 0,
      grossLoss: 0,
      maxWinTrade: 0,
      maxLossTrade: 0,
      maxHistoricalDrawdown: { dollar: 0, percent: 0 },
    };
  }

  let grossProfit = 0;
  let grossLoss = 0;
  let winCount = 0;
  let lossCount = 0;

  // R-Multiple accumulators
  let totalWinR = 0;
  let totalLossR = 0;
  let rCount = 0;
  let winRCount = 0;
  let lossRCount = 0;

  let maxWinTrade = 0;
  let maxLossTrade = 0;

  trades.forEach((t) => {
    if (t.pnl > 0) {
      grossProfit += t.pnl;
      winCount++;
      if (t.pnl > maxWinTrade) maxWinTrade = t.pnl;
    } else if (t.pnl < 0) {
      grossLoss += Math.abs(t.pnl);
      lossCount++;
      if (t.pnl < maxLossTrade) maxLossTrade = t.pnl;
    }

    // R-Multiple (P3): rated trades only, one formula (@/lib/risk); unrated (null risk) never counts as 0R.
    const r = isRatedForR(t) ? rMultiple(t.pnl, t.riskAmount) : null;

    if (r != null) {
      rCount++;
      if (r > 0) {
        totalWinR += r;
        winRCount++;
      } else if (r < 0) {
        totalLossR += Math.abs(r);
        lossRCount++;
      }
    }
  });

  // Profit Factor (P3: @/lib/stats, 99.99 cap; the "infinite" flag stays for the display)
  const profitFactor = statsProfitFactor(trades);
  const isProfitFactorInfinite = grossLoss === 0 && grossProfit > 0;

  // Averages for R (avgR from @/lib/stats: unrated excluded; 2 decimals, 0 when none rated as before)
  const avgRValue = statsAvgR(trades);
  const avgR = avgRValue != null ? Number(avgRValue.toFixed(2)) : 0;
  const avgWinR = winRCount > 0 ? Number((totalWinR / winRCount).toFixed(2)) : 0;
  const avgLossR = lossRCount > 0 ? Number((totalLossR / lossRCount).toFixed(2)) : 0;

  // Expectancy ($ and R)
  const totalDecisive = winCount + lossCount;
  // stats.winRate is a percent (0-100, BE excluded); expectancy needs the 0-1 fraction.
  const winRate = statsWinRate(trades) / 100;
  const lossRate = totalDecisive > 0 ? lossCount / totalDecisive : 0;
  const avgWinDollar = winCount > 0 ? grossProfit / winCount : 0;
  const avgLossDollar = lossCount > 0 ? grossLoss / lossCount : 0;

  const expectancyDollar = Number(((winRate * avgWinDollar) - (lossRate * avgLossDollar)).toFixed(2));
  const expectancyR = Number(((winRate * avgWinR) - (lossRate * avgLossR)).toFixed(2));

  // Calculate Streaks and Drawdown (chronological order)
  const sorted = [...trades].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  let maxConsecutiveWins = 0;
  let maxConsecutiveLosses = 0;
  let curWins = 0;
  let curLosses = 0;

  const baseBalance = initialBalance && initialBalance > 0 ? initialBalance : 0;
  let runningEquity = baseBalance;
  let peakEquity = baseBalance;
  let cumPnL = 0;
  let peakPnL = 0;
  let maxDdDollar = 0;
  let maxDdPercent = 0;

  sorted.forEach((t) => {
    // Streaks
    if (t.result === "Win") {
      curWins++;
      curLosses = 0;
      if (curWins > maxConsecutiveWins) maxConsecutiveWins = curWins;
    } else if (t.result === "Loss") {
      curLosses++;
      curWins = 0;
      if (curLosses > maxConsecutiveLosses) maxConsecutiveLosses = curLosses;
    } else {
      curWins = 0;
      curLosses = 0;
    }

    // Historical Drawdown
    cumPnL += t.pnl;
    if (cumPnL > peakPnL) peakPnL = cumPnL;
    const drop = peakPnL - cumPnL;
    if (drop > maxDdDollar) maxDdDollar = drop;

    if (baseBalance > 0) {
      runningEquity += t.pnl;
      if (runningEquity > peakEquity) peakEquity = runningEquity;
      const ddDol = peakEquity - runningEquity;
      const ddPct = peakEquity > 0 ? (ddDol / peakEquity) * 100 : 0;
      if (ddPct > maxDdPercent) maxDdPercent = ddPct;
    }
  });

  if (baseBalance === 0 && peakPnL > 0) {
    maxDdPercent = (maxDdDollar / peakPnL) * 100;
  }

  // Current Streak from the most recent trades
  let currentStreak: { type: "Win" | "Loss" | "None"; count: number } = { type: "None", count: 0 };
  if (sorted.length > 0) {
    const lastResult = sorted[sorted.length - 1].result;
    if (lastResult === "Win" || lastResult === "Loss") {
      let streak = 0;
      for (let i = sorted.length - 1; i >= 0; i--) {
        if (sorted[i].result === lastResult) {
          streak++;
        } else if (sorted[i].result === "Break Even") {
          continue; // skip break even
        } else {
          break;
        }
      }
      currentStreak = { type: lastResult, count: streak };
    }
  }

  return {
    profitFactor,
    isProfitFactorInfinite,
    avgR,
    avgWinR,
    avgLossR,
    tradesWithR: rCount,
    maxConsecutiveWins,
    maxConsecutiveLosses,
    currentStreak,
    expectancyDollar,
    expectancyR,
    grossProfit: Number(grossProfit.toFixed(2)),
    grossLoss: Number(grossLoss.toFixed(2)),
    maxWinTrade: Number(maxWinTrade.toFixed(2)),
    maxLossTrade: Number(maxLossTrade.toFixed(2)),
    maxHistoricalDrawdown: {
      dollar: Number(maxDdDollar.toFixed(2)),
      percent: Number(maxDdPercent.toFixed(2)),
    },
  };
}

export type TimeframeFilter = "all" | "today" | "30days" | "month" | "week";

export interface TradingDayOptions {
  tz?: string | null;
  resetOverride?: ResetOverride | null;
  now?: Date;
}

const SHORT_DAY_FORMATTER = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "2-digit",
  timeZone: "UTC",
});

function toYmdUtc(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseYmdUtc(dayKey: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey);
  if (!m) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

/** Formats a YYYY-MM-DD trading-day key as "MMM dd" strictly in UTC (never shifted by browser TZ). */
export function formatTradingDayShort(dayKey: string): string {
  const dt = parseYmdUtc(dayKey);
  return dt ? SHORT_DAY_FORMATTER.format(dt) : dayKey;
}

/** Compares a trade's trading-day key against today's trading-day key for timeframe filters. */
export function isTradingDayInTimeframe(
  tradeKey: string,
  todayKey: string,
  timeframe: TimeframeFilter,
): boolean {
  if (timeframe === "all") return true;
  if (timeframe === "today") return tradeKey === todayKey;
  const todayUtc = parseYmdUtc(todayKey);
  if (!todayUtc) return false;

  if (timeframe === "month") {
    return tradeKey.slice(0, 7) === todayKey.slice(0, 7);
  }
  if (timeframe === "week") {
    // Monday-start week containing todayKey
    const dow = todayUtc.getUTCDay();
    const daysSinceMonday = (dow + 6) % 7;
    const monday = new Date(
      Date.UTC(todayUtc.getUTCFullYear(), todayUtc.getUTCMonth(), todayUtc.getUTCDate() - daysSinceMonday),
    );
    return tradeKey >= toYmdUtc(monday);
  }
  if (timeframe === "30days") {
    const start30 = new Date(
      Date.UTC(todayUtc.getUTCFullYear(), todayUtc.getUTCMonth(), todayUtc.getUTCDate() - 30),
    );
    return tradeKey >= toYmdUtc(start30);
  }
  return true;
}

/**
 * Filters a list of trades according to a selected timeframe using consistent tradingDayKey boundaries.
 */
export function filterTradesByTimeframe(
  trades: Trade[],
  timeframe: TimeframeFilter,
  options?: TradingDayOptions,
): Trade[] {
  if (timeframe === "all") return trades;

  const tz = options?.tz || fallbackTimeZone();
  const now = options?.now ?? new Date();
  const todayKey = tradingDayKey(now, tz, options?.resetOverride);

  return trades.filter((t) => {
    const tradeDate = new Date(t.date);
    if (isNaN(tradeDate.getTime())) return false;
    const key = tradingDayKey(tradeDate, tz, options?.resetOverride);
    return isTradingDayInTimeframe(key, todayKey, timeframe);
  });
}

/**
 * Calculates Drawdown Series from High Water Mark (Equity, Peak, Drawdown $, and %).
 */
export function calculateDrawdownSeries(trades: Trade[], initialBalance: number = 100000): DrawdownPoint[] {
  if (!trades || trades.length === 0) return [];

  const sorted = [...trades].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  let runningEquity = initialBalance;
  let peak = initialBalance;

  return sorted.map((t) => {
    runningEquity += t.pnl;
    if (runningEquity > peak) {
      peak = runningEquity;
    }
    const drawdownDollar = Math.max(0, peak - runningEquity);
    const drawdownPercent = peak > 0 ? Number(((drawdownDollar / peak) * 100).toFixed(2)) : 0;

    let formattedDate = t.date;
    try {
      const parsed = typeof t.date === "string" ? parseISO(t.date) : new Date(t.date);
      if (!isNaN(parsed.getTime())) {
        formattedDate = format(parsed, "MMM dd HH:mm");
      }
    } catch {
      formattedDate = t.date;
    }

    return {
      date: t.date,
      formattedDate,
      equity: Number(runningEquity.toFixed(2)),
      peak: Number(peak.toFixed(2)),
      drawdownDollar: Number(drawdownDollar.toFixed(2)),
      drawdownPercent,
      underwaterPercent: -Math.abs(drawdownPercent),
    };
  });
}

/**
 * Groups trades by their trading-day key (YYYY-MM-DD) using user timezone + per-account reset override.
 */
export function groupTradesByTradingDay(
  trades: readonly Trade[],
  tz: string,
  resetOverride?: ResetOverride | null,
): Record<string, { pnl: number; count: number; trades: Trade[] }> {
  const data: Record<string, { pnl: number; count: number; trades: Trade[] }> = {};
  for (const trade of trades) {
    try {
      const parsed = typeof trade.date === "string" ? parseISO(trade.date) : new Date(trade.date);
      if (isNaN(parsed.getTime())) continue;
      const dStr = tradingDayKey(parsed, tz, resetOverride);
      if (!data[dStr]) {
        data[dStr] = { pnl: 0, count: 0, trades: [] };
      }
      data[dStr].pnl += trade.pnl;
      data[dStr].count += 1;
      data[dStr].trades.push(trade);
    } catch {
      // ignore parse error
    }
  }
  return data;
}

/**
 * Aggregates trades into daily PnL points (Daily PnL bar chart) keyed by tradingDayKey.
 */
export function calculateDailyPnLSeries(
  trades: Trade[],
  options?: Pick<TradingDayOptions, "tz" | "resetOverride">,
): DailyPnLPoint[] {
  if (!trades || trades.length === 0) return [];

  const tz = options?.tz || fallbackTimeZone();
  const map = new Map<string, { pnl: number; count: number; wins: number; losses: number }>();

  trades.forEach((t) => {
    try {
      const parsed = typeof t.date === "string" ? parseISO(t.date) : new Date(t.date);
      if (isNaN(parsed.getTime())) return;
      const key = tradingDayKey(parsed, tz, options?.resetOverride);
      const current = map.get(key) || { pnl: 0, count: 0, wins: 0, losses: 0 };
      current.pnl += t.pnl;
      current.count += 1;
      if (t.result === "Win") current.wins += 1;
      else if (t.result === "Loss") current.losses += 1;
      map.set(key, current);
    } catch {
      // ignore
    }
  });

  const sortedKeys = Array.from(map.keys()).sort();

  return sortedKeys.map((key) => {
    const item = map.get(key)!;
    return {
      date: key,
      formattedDate: formatTradingDayShort(key),
      pnl: Number(item.pnl.toFixed(2)),
      tradeCount: item.count,
      wins: item.wins,
      losses: item.losses,
    };
  });
}

/**
 * Dissects actual capital loss leakage caused by mistakes, avoiding misleading positive sums.
 */
export function calculateMistakeLeakage(trades: Trade[]): MistakeLeakageResult {
  if (!trades || trades.length === 0) {
    return { leakageList: [], totalLeaked: 0, costliestMistake: null };
  }

  const map = new Map<string, { totalLoss: number; lossCount: number; totalCount: number; winCount: number; netPnl: number; trades: Trade[] }>();

  trades.forEach((t) => {
    if (!isDisciplineMistake(t)) return;
    const tag = t.mistake.trim();
    const current = map.get(tag) || { totalLoss: 0, lossCount: 0, totalCount: 0, winCount: 0, netPnl: 0, trades: [] };
    current.trades.push(t);
    current.totalCount += 1;
    current.netPnl += t.pnl;
    if (t.pnl < 0) {
      current.totalLoss += Math.abs(t.pnl);
      current.lossCount += 1;
    } else if (t.pnl > 0) {
      current.winCount += 1;
    }
    map.set(tag, current);
  });

  let totalLeaked = 0;
  const leakageList: MistakeLeakageItem[] = [];

  map.forEach((val, key) => {
    totalLeaked += val.totalLoss;
    leakageList.push({
      mistake: key,
      totalLoss: Number(val.totalLoss.toFixed(2)),
      lossCount: val.lossCount,
      totalCount: val.totalCount,
      winCount: val.winCount,
      winRate: Math.round(statsWinRate(val.trades)),
      netPnl: Number(val.netPnl.toFixed(2)),
    });
  });

  // Sort by total loss leaked descending
  leakageList.sort((a, b) => b.totalLoss - a.totalLoss);

  const costliestMistake = leakageList.length > 0 && leakageList[0].totalLoss > 0
    ? leakageList[0].mistake
    : null;

  return {
    leakageList,
    totalLeaked: Number(totalLeaked.toFixed(2)),
    costliestMistake,
  };
}

/**
 * Compares disciplined (Calm) performance vs impulsive / emotional execution.
 */
export function calculateEmotionBreakdown(trades: Trade[]): EmotionDisciplineComparison {
  const result: EmotionDisciplineComparison = {
    calm: { totalTrades: 0, winRate: 0, netPnl: 0, wins: 0, losses: 0 },
    emotional: { totalTrades: 0, winRate: 0, netPnl: 0, wins: 0, losses: 0 },
    unratedCount: 0,
  };

  if (!trades || trades.length === 0) return result;

  const calmTrades: Trade[] = [];
  const emotionalTrades: Trade[] = [];
  trades.forEach((t) => {
    const emo = t.emotion?.trim();
    // P4 (D-13): no emotion / UNRATED is excluded (never counted as Calm).
    if (!emo || emo === UNRATED) {
      result.unratedCount += 1;
      return;
    }
    const isCalm = emo === "Calm" || emo === "Bình tĩnh" || emo === "Disciplined";
    const target = isCalm ? result.calm : result.emotional;
    (isCalm ? calmTrades : emotionalTrades).push(t);

    target.totalTrades += 1;
    target.netPnl += t.pnl;
    if (t.result === "Win") target.wins += 1;
    else if (t.result === "Loss") target.losses += 1;
  });

  const finishGroup = (group: EmotionGroupPerformance, items: Trade[]) => {
    group.winRate = Math.round(statsWinRate(items));
    group.netPnl = Number(group.netPnl.toFixed(2));
  };

  finishGroup(result.calm, calmTrades);
  finishGroup(result.emotional, emotionalTrades);

  return result;
}

export interface SideStats {
  count: number;
  wins: number;
  losses: number;
  winRate: number;
  netPnl: number;
}

export interface SidePerformanceSummary {
  long: SideStats;
  short: SideStats;
  unspecifiedCount: number;
}

/**
 * Compares Long vs Short performance. Legacy trades with side = null/undefined are counted
 * in `unspecifiedCount` and are never attributed to Long or Short.
 */
export function calculateSidePerformance(trades: readonly Trade[]): SidePerformanceSummary {
  const empty = (): SideStats => ({ count: 0, wins: 0, losses: 0, winRate: 0, netPnl: 0 });
  const longTrades: Trade[] = [];
  const shortTrades: Trade[] = [];
  let unspecifiedCount = 0;

  for (const t of trades) {
    if (t.side === "Long") longTrades.push(t);
    else if (t.side === "Short") shortTrades.push(t);
    else unspecifiedCount += 1;
  }

  const summarize = (items: Trade[]): SideStats => {
    if (items.length === 0) return empty();
    let wins = 0;
    let losses = 0;
    let netPnl = 0;
    for (const t of items) {
      netPnl += t.pnl;
      if (t.result === "Win") wins += 1;
      else if (t.result === "Loss") losses += 1;
    }
    return {
      count: items.length,
      wins,
      losses,
      winRate: Math.round(statsWinRate(items)),
      netPnl: Number(netPnl.toFixed(2)),
    };
  };

  return {
    long: summarize(longTrades),
    short: summarize(shortTrades),
    unspecifiedCount,
  };
}

export interface TradeCostSummary {
  totalFees: number;
  totalFunding: number;
  totalGrossPnl: number;
  tradesWithCostData: number;
}

/**
 * Aggregates execution fees, funding/swap, and gross PnL across trades.
 * Legacy trades without cost breakdown contribute 0 fee, 0 funding, and grossPnl = pnl.
 */
export function calculateCostSummary(trades: readonly Trade[]): TradeCostSummary {
  if (!trades || trades.length === 0) {
    return { totalFees: 0, totalFunding: 0, totalGrossPnl: 0, tradesWithCostData: 0 };
  }

  let totalFees = 0;
  let totalFunding = 0;
  let totalGrossPnl = 0;
  let tradesWithCostData = 0;

  for (const t of trades) {
    const fee = typeof t.fee === "number" && Number.isFinite(t.fee) ? t.fee : 0;
    const funding = typeof t.funding === "number" && Number.isFinite(t.funding) ? t.funding : 0;
    const hasExplicitGross = typeof t.grossPnl === "number" && Number.isFinite(t.grossPnl);
    const gross = hasExplicitGross ? t.grossPnl! : t.pnl + fee - funding;

    totalFees += fee;
    totalFunding += funding;
    totalGrossPnl += gross;

    if (hasExplicitGross || fee !== 0 || funding !== 0) {
      tradesWithCostData += 1;
    }
  }

  return {
    totalFees: Number(totalFees.toFixed(2)),
    totalFunding: Number(totalFunding.toFixed(2)),
    totalGrossPnl: Number(totalGrossPnl.toFixed(2)),
    tradesWithCostData,
  };
}

export interface AssetPerformance {
  asset: string;
  count: number;
  winRate: number;
  netPnl: number;
  /** null when no trade of this asset carries a risk. */
  avgR: number | null;
  totalFees: number;
}

/** Results per root symbol (`MNQH7` + `MNQ`), best net PnL first. */
export function calculateAssetPerformance(trades: readonly Trade[]): AssetPerformance[] {
  const groups = new Map<string, Trade[]>();
  for (const t of trades) {
    const asset = rootSymbol(t.asset);
    const items = groups.get(asset);
    if (items) items.push(t);
    else groups.set(asset, [t]);
  }
  return Array.from(groups, ([asset, items]) => ({
    asset,
    count: items.length,
    winRate: Math.round(statsWinRate(items)),
    netPnl: Number(items.reduce((sum, t) => sum + t.pnl, 0).toFixed(2)),
    avgR: statsAvgR(items),
    totalFees: calculateCostSummary(items).totalFees,
  })).sort((a, b) => b.netPnl - a.netPnl);
}

export interface CleanEdgeComparison {
  actualPnl: number;
  actualWinRate: number;
  totalTrades: number;
  cleanTradesCount: number;
  cleanPnl: number;
  cleanWinRate: number;
  mistakeTradesCount: number;
  mistakeImpactDollar: number;
}

/**
 * Explicit discipline mistake check shared across Clean Edge, Mistake Leakage,
 * Execution Matrix, and Equity Comparison.
 */
export function isDisciplineMistake(t: Pick<Trade, "mistake">): boolean {
  const raw = t.mistake?.trim() ?? "";
  return raw !== "" && raw !== "None" && raw !== UNRATED;
}

/**
 * Compares actual trading results against "Clean Edge" (excluding mistake-tagged trades).
 */
export function calculateCleanEdgeComparison(trades: readonly Trade[]): CleanEdgeComparison {
  if (!trades || trades.length === 0) {
    return {
      actualPnl: 0,
      actualWinRate: 0,
      totalTrades: 0,
      cleanTradesCount: 0,
      cleanPnl: 0,
      cleanWinRate: 0,
      mistakeTradesCount: 0,
      mistakeImpactDollar: 0,
    };
  }

  let actualSum = 0;
  let cleanSum = 0;
  const cleanTrades: Trade[] = [];

  for (const t of trades) {
    actualSum += t.pnl;
    if (!isDisciplineMistake(t)) {
      cleanTrades.push(t);
      cleanSum += t.pnl;
    }
  }

  const actualPnl = Number(actualSum.toFixed(2));
  const cleanPnl = Number(cleanSum.toFixed(2));
  const mistakeImpactDollar = Number((actualPnl - cleanPnl).toFixed(2));

  return {
    actualPnl,
    actualWinRate: Math.round(statsWinRate(trades)),
    totalTrades: trades.length,
    cleanTradesCount: cleanTrades.length,
    cleanPnl,
    cleanWinRate: Math.round(statsWinRate(cleanTrades)),
    mistakeTradesCount: trades.length - cleanTrades.length,
    mistakeImpactDollar,
  };
}

export interface ExecutionQuadrant {
  count: number;
  pnl: number;
  sharePercent: number;
}

export interface ExecutionMatrixResult {
  disciplinedWin: ExecutionQuadrant;
  disciplinedLoss: ExecutionQuadrant;
  mistakeLoss: ExecutionQuadrant;
  mistakeWin: ExecutionQuadrant;
  ratedDecisiveCount: number;
  breakEvenCount: number;
  unratedCount: number;
  totalTrades: number;
}

/**
 * 4-Quadrant Execution Matrix ("Disciplined vs Lucky"):
 * - Excludes unrated/empty mistake tags into `unratedCount` so untagged CSV imports
 *   are never falsely credited as "Disciplined".
 * - Counts rated zero-PnL trades separately in `breakEvenCount`.
 * - Buckets rated decisive trades (pnl !== 0) into the 4 quadrants with integer % shares.
 */
export function calculateExecutionMatrix(trades: readonly Trade[]): ExecutionMatrixResult {
  const acc = {
    disciplinedWin: { count: 0, pnl: 0 },
    disciplinedLoss: { count: 0, pnl: 0 },
    mistakeLoss: { count: 0, pnl: 0 },
    mistakeWin: { count: 0, pnl: 0 },
  };
  let unratedCount = 0;
  let breakEvenCount = 0;
  let ratedDecisiveCount = 0;

  if (trades && trades.length > 0) {
    for (const t of trades) {
      const raw = t.mistake?.trim() ?? "";
      if (raw === "" || raw === UNRATED) {
        unratedCount += 1;
        continue;
      }

      if (t.pnl === 0) {
        breakEvenCount += 1;
        continue;
      }

      ratedDecisiveCount += 1;
      const isMistake = isDisciplineMistake(t);
      if (isMistake) {
        if (t.pnl > 0) {
          acc.mistakeWin.count += 1;
          acc.mistakeWin.pnl += t.pnl;
        } else {
          acc.mistakeLoss.count += 1;
          acc.mistakeLoss.pnl += t.pnl;
        }
      } else {
        if (t.pnl > 0) {
          acc.disciplinedWin.count += 1;
          acc.disciplinedWin.pnl += t.pnl;
        } else {
          acc.disciplinedLoss.count += 1;
          acc.disciplinedLoss.pnl += t.pnl;
        }
      }
    }
  }

  const finish = (bucket: { count: number; pnl: number }): ExecutionQuadrant => ({
    count: bucket.count,
    pnl: Number(bucket.pnl.toFixed(2)),
    sharePercent: ratedDecisiveCount > 0 ? Math.round((bucket.count / ratedDecisiveCount) * 100) : 0,
  });

  return {
    disciplinedWin: finish(acc.disciplinedWin),
    disciplinedLoss: finish(acc.disciplinedLoss),
    mistakeLoss: finish(acc.mistakeLoss),
    mistakeWin: finish(acc.mistakeWin),
    ratedDecisiveCount,
    breakEvenCount,
    unratedCount,
    totalTrades: trades ? trades.length : 0,
  };
}

export interface EquityComparisonPoint {
  date: string;
  rawDate: string;
  balance: number;
  cleanBalance: number;
  pnl: number;
  /** balance - cleanBalance (negative when mistakes dragged equity below the clean curve) */
  gap: number;
  hasMistake: boolean;
}

export interface EquityComparisonResult {
  points: EquityComparisonPoint[];
  hasAnyMistake: boolean;
  finalBalance: number;
  finalCleanBalance: number;
  finalGap: number;
}

/**
 * Builds the chronological Equity Curve series alongside the hypothetical "No-Mistake" curve.
 * `balance` accumulates every trade; `cleanBalance` accumulates only trades where `!isDisciplineMistake(t)`.
 */
export function calculateEquityComparisonSeries(
  trades: readonly Trade[],
  initialBalance: number,
): EquityComparisonResult {
  const base = Number.isFinite(initialBalance) ? initialBalance : 0;
  if (!trades || trades.length === 0) {
    const roundedBase = Number(base.toFixed(2));
    return {
      points: [],
      hasAnyMistake: false,
      finalBalance: roundedBase,
      finalCleanBalance: roundedBase,
      finalGap: 0,
    };
  }

  const sorted = [...trades].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  let runningBalance = base;
  let runningCleanBalance = base;
  let hasAnyMistake = false;

  const points: EquityComparisonPoint[] = sorted.map((t) => {
    const hasMistake = isDisciplineMistake(t);
    if (hasMistake) hasAnyMistake = true;

    runningBalance += t.pnl;
    if (!hasMistake) {
      runningCleanBalance += t.pnl;
    }

    let dateLabel = t.date;
    try {
      const parsed = typeof t.date === "string" ? parseISO(t.date) : new Date(t.date);
      if (!isNaN(parsed.getTime())) {
        dateLabel = format(parsed, "MMM dd HH:mm");
      }
    } catch {
      dateLabel = t.date;
    }

    const balance = Number(runningBalance.toFixed(2));
    const cleanBalance = Number(runningCleanBalance.toFixed(2));
    const gap = Number((balance - cleanBalance).toFixed(2));

    return {
      date: dateLabel,
      rawDate: t.date,
      balance,
      cleanBalance,
      pnl: t.pnl,
      gap,
      hasMistake,
    };
  });

  const last = points[points.length - 1];
  return {
    points,
    hasAnyMistake,
    finalBalance: last.balance,
    finalCleanBalance: last.cleanBalance,
    finalGap: last.gap,
  };
}

export type WeekdayKey = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export interface DayOfWeekPerformance {
  dayKey: WeekdayKey;
  netPnl: number;
  tradeCount: number;
  wins: number;
  losses: number;
  winRate: number;
}

const ORDERED_WEEKDAYS: readonly WeekdayKey[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/**
 * Aggregates performance into 7 ordered Monday -> Sunday buckets using `tradingDayKey`
 * so overnight futures/crypto trades align 100% with Dashboard & Calendar.
 */
export function calculateDayOfWeekPerformance(
  trades: readonly Trade[],
  opts?: Pick<TradingDayOptions, "tz" | "resetOverride">,
): DayOfWeekPerformance[] {
  const buckets = ORDERED_WEEKDAYS.map((dayKey) => ({
    dayKey,
    netPnl: 0,
    wins: 0,
    losses: 0,
    trades: [] as Trade[],
  }));

  if (trades && trades.length > 0) {
    const tz = opts?.tz || fallbackTimeZone();
    for (const t of trades) {
      try {
        const parsed = typeof t.date === "string" ? parseISO(t.date) : new Date(t.date);
        if (isNaN(parsed.getTime())) continue;
        const dayKey = tradingDayKey(parsed, tz, opts?.resetOverride);
        const utcDay = new Date(`${dayKey}T12:00:00Z`).getUTCDay(); // 0=Sun..6=Sat
        const idx = (utcDay + 6) % 7; // 0=Mon..6=Sun
        const bucket = buckets[idx];
        bucket.netPnl += t.pnl;
        if (t.pnl > 0) bucket.wins += 1;
        else if (t.pnl < 0) bucket.losses += 1;
        bucket.trades.push(t);
      } catch {
        // ignore unparseable trade dates
      }
    }
  }

  return buckets.map((b) => ({
    dayKey: b.dayKey,
    netPnl: Number(b.netPnl.toFixed(2)),
    tradeCount: b.trades.length,
    wins: b.wins,
    losses: b.losses,
    winRate: Math.round(statsWinRate(b.trades)),
  }));
}




export interface TimingBucket {
  /** Hour 0-23, or the trade number 1-5 (5 = fifth and later). */
  key: number;
  tradeCount: number;
  winRate: number;
  netPnl: number;
  /** null when no trade in the bucket has a risk set. */
  avgR: number | null;
}

/** A conclusion needs at least this many trades. */
export const TIMING_MIN_TRADES = 10;

function toTimingBucket(key: number, trades: Trade[]): TimingBucket {
  return {
    key,
    tradeCount: trades.length,
    winRate: Math.round(statsWinRate(trades)),
    netPnl: Number(trades.reduce((sum, t) => sum + t.pnl, 0).toFixed(2)),
    avgR: statsAvgR(trades),
  };
}

function hourIn(tz?: string | null): (at: number) => number {
  const hour = new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: tz || fallbackTimeZone() });
  return (at) => Number(hour.format(at)) % 24;
}

/** 24 buckets by the hour of `date` in the user's timezone. */
export function calculateHourPerformance(trades: readonly Trade[], tz?: string | null): TimingBucket[] {
  const hourOf = hourIn(tz);
  const groups: Trade[][] = Array.from({ length: 24 }, () => []);
  for (const t of trades) {
    const at = Date.parse(t.date);
    if (!Number.isNaN(at)) groups[hourOf(at)].push(t);
  }
  return groups.map((g, i) => toTimingBucket(i, g));
}

/** Each trade's number within its trading day, 5 = fifth and later. */
function tradeNumbers(history: readonly Trade[], opts?: Pick<TradingDayOptions, "tz" | "resetOverride">) {
  const numbers = new Map<string, number>();
  const days = groupTradesByTradingDay(history, opts?.tz || fallbackTimeZone(), opts?.resetOverride);
  for (const day of Object.values(days)) {
    [...day.trades]
      .sort((a, b) => Date.parse(a.date) - Date.parse(b.date) || a.id.localeCompare(b.id))
      .forEach((t, i) => numbers.set(t.id, Math.min(i + 1, 5)));
  }
  return numbers;
}

/**
 * Buckets 1, 2, 3, 4, 5+ by the trade's number within its trading day. The number comes from
 * `history` (one account, unfiltered), so a timeframe filter never renumbers trades.
 */
export function calculateTradeNumberPerformance(
  trades: readonly Trade[],
  history: readonly Trade[],
  opts?: Pick<TradingDayOptions, "tz" | "resetOverride">,
): TimingBucket[] {
  const numbers = tradeNumbers(history, opts);
  return [1, 2, 3, 4, 5].map((n) => toTimingBucket(n, trades.filter((t) => numbers.get(t.id) === n)));
}

/** The "from the Nth trade on" group (N >= 2) that loses the most with enough trades; null if none. */
export function worstTradeNumberTail(buckets: readonly TimingBucket[]) {
  let worst: { from: number; tradeCount: number; netPnl: number } | null = null;
  for (let from = 5; from >= 2; from--) {
    const tail = buckets.filter((b) => b.key >= from);
    const tradeCount = tail.reduce((n, b) => n + b.tradeCount, 0);
    const netPnl = Number(tail.reduce((sum, b) => sum + b.netPnl, 0).toFixed(2));
    if (tradeCount >= TIMING_MIN_TRADES && netPnl < 0 && (!worst || netPnl < worst.netPnl)) {
      worst = { from, tradeCount, netPnl };
    }
  }
  return worst;
}

/** The hour that loses the most with enough trades; null if none. */
export function worstHour(buckets: readonly TimingBucket[]): TimingBucket | null {
  const losing = buckets.filter((b) => b.tradeCount >= TIMING_MIN_TRADES && b.netPnl < 0);
  return losing.sort((a, b) => a.netPnl - b.netPnl)[0] ?? null;
}

/**
 * The one warning worth showing before the next trade: its number in the day first, then the
 * current hour. `history` is one account, unfiltered. avgR / avgPnl are per trade.
 */
export function pickEdgeNudge(
  history: readonly Trade[],
  { tz, resetOverride, todayCount, now }: { tz: string; resetOverride?: ResetOverride | null; todayCount: number; now: Date },
) {
  const next = todayCount + 1;
  const tail = worstTradeNumberTail(calculateTradeNumberPerformance(history, history, { tz, resetOverride }));
  if (tail && next >= tail.from) {
    const numbers = tradeNumbers(history, { tz, resetOverride });
    const avgR = statsAvgR(history.filter((t) => (numbers.get(t.id) ?? 0) >= tail.from));
    return { kind: "number" as const, next, from: tail.from, avgR, avgPnl: tail.netPnl / tail.tradeCount };
  }
  const bad = worstHour(calculateHourPerformance(history, tz));
  if (bad && bad.key === hourIn(tz)(now.getTime())) {
    return { kind: "hour" as const, hour: bad.key, avgR: bad.avgR, avgPnl: bad.netPnl / bad.tradeCount };
  }
  return null;
}
