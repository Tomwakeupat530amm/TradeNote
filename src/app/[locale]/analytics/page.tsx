/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useTradeStore } from "@/store/useTradeStore";
import type { Trade } from "@/store/useTradeStore";
import { winRate as statsWinRate } from "@/lib/stats";
import { useAccountStore } from "@/store/useAccountStore";
import { 
  BarChart, Bar, Cell, Area, AreaChart, ComposedChart, Line, Legend,
  XAxis, YAxis, CartesianGrid, ReferenceLine, Tooltip as RechartsTooltip, ResponsiveContainer
} from "recharts";
import { Suspense, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { motion, Variants } from "framer-motion";
import {
  Activity,
  BarChart2,
  Sparkles,
  Scale,
  Compass,
  Flame,
  Award,
  TrendingUp,
  TrendingDown,
  Calendar,
  AlertTriangle,
  ShieldAlert,
  Brain,
  Zap,
  Dice5,
} from "lucide-react";
import { usePathname, useRouter } from "@/i18n/routing";
import { useTranslations } from "next-intl";
import { AICoachModal } from "@/components/AICoachModal";
import { SimulatorWorkspace } from "@/app/[locale]/simulator/components/SimulatorWorkspace";
import { 
  calculateExtendedStats, 
  filterTradesByTimeframe, 
  TimeframeFilter,
  calculateDrawdownSeries,
  calculateDailyPnLSeries,
  calculateMistakeLeakage,
  calculateEmotionBreakdown,
  calculateSidePerformance,
  calculateAssetPerformance,
  calculateCostSummary,
  calculateCleanEdgeComparison,
  calculateExecutionMatrix,
  calculateEquityComparisonSeries,
  calculateDayOfWeekPerformance,
  type WeekdayKey,
} from "@/lib/analyticsMath";
import { useFormat } from "@/lib/useFormat";
import { formatR, EMPTY_VALUE } from "@/lib/format";
import { dailyLossLimit, dailyProfitTargetAmount } from "@/lib/hardStop";
import { detectSession } from "@/lib/sessionUtils";
import clsx from "clsx";
import { UNRATED } from "@/lib/psychology";
import { TradesLoadBanner } from "@/components/TradesLoadBanner";
import { useTradingDay } from "@/hooks/useTradingDay";
import { TimingEdgeCard } from "@/components/analytics/TimingEdgeCard";
import { AutoMistakesCard } from "@/components/analytics/AutoMistakesCard";
import { accountResetOverride } from "@/lib/propRisk";

const containerVariants: Variants = {
  hidden: { opacity: 0 },
  show: {
    opacity: 1,
    transition: { staggerChildren: 0.1 }
  }
};

const itemVariants: Variants = {
  hidden: { opacity: 0, y: 20 },
  show: { opacity: 1, y: 0, transition: { type: "spring", stiffness: 300, damping: 24 } }
};

type AnalyticsTab = "overview" | "simulator";

function AnalyticsContent() {
  const { trades } = useTradeStore();
  const { accounts, activeAccountId } = useAccountStore();
  const activeAccount = accounts.find((a) => a.id === activeAccountId);
  const t = useTranslations("Analytics");
  const tStats = useTranslations("Stats");
  const fmt = useFormat();
  const tradingDay = useTradingDay();
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const urlTab: AnalyticsTab = searchParams?.get("tab") === "simulator" ? "simulator" : "overview";
  const [prevUrlTab, setPrevUrlTab] = useState<AnalyticsTab>(urlTab);
  const [activeTab, setActiveTab] = useState<AnalyticsTab>(urlTab);

  if (urlTab !== prevUrlTab) {
    setPrevUrlTab(urlTab);
    setActiveTab(urlTab);
  }

  const handleTabChange = (nextTab: AnalyticsTab) => {
    setActiveTab(nextTab);
    const params = new URLSearchParams(searchParams?.toString() ?? "");
    if (nextTab === "simulator") {
      params.set("tab", "simulator");
    } else {
      params.delete("tab");
    }
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const resetOverride = useMemo(() => accountResetOverride(activeAccount), [activeAccount]);
  const [isAICoachOpen, setIsAICoachOpen] = useState(false);
  const [timeframe, setTimeframe] = useState<TimeframeFilter>("all");
  const [chartViewMode, setChartViewMode] = useState<"equity" | "drawdown" | "daily">("equity");

  // Raw trades for active account
  const rawAccountTrades = useMemo(() => {
    return trades
      .filter((t) => t.accountId === activeAccountId)
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  }, [trades, activeAccountId]);

  // Apply timeframe filter using tradingDayKey
  const accountTrades = useMemo(() => {
    return filterTradesByTimeframe(rawAccountTrades, timeframe, { tz: tradingDay.tz, resetOverride });
  }, [rawAccountTrades, timeframe, tradingDay.tz, resetOverride]);

  // Extended deep metrics (Profit Factor, Avg R, Streaks, Expectancy, Max Win/Loss, Drawdown)
  const extendedStats = useMemo(() => {
    return calculateExtendedStats(accountTrades, activeAccount?.initialBalance);
  }, [accountTrades, activeAccount?.initialBalance]);

  // Multi-view: Equity Curve + Dashed "Without Mistakes" Comparison Data
  const equityComparison = useMemo(() => {
    if (!activeAccount) {
      return calculateEquityComparisonSeries([], 0);
    }
    return calculateEquityComparisonSeries(accountTrades, activeAccount.initialBalance);
  }, [accountTrades, activeAccount]);
  const equityData = equityComparison.points;

  // Multi-view: Drawdown Data
  const drawdownData = useMemo(() => {
    return calculateDrawdownSeries(accountTrades, activeAccount?.initialBalance || 100000);
  }, [accountTrades, activeAccount?.initialBalance]);

  // Multi-view: Daily PnL Data (grouped by tradingDayKey + per-account resetOverride)
  const dailyPnLData = useMemo(() => {
    return calculateDailyPnLSeries(accountTrades, { tz: tradingDay.tz, resetOverride });
  }, [accountTrades, tradingDay.tz, resetOverride]);

  // Deep Analysis: Mistake Leakage
  const mistakeLeakage = useMemo(() => {
    return calculateMistakeLeakage(accountTrades);
  }, [accountTrades]);

  // Deep Analysis: Emotion Discipline Breakdown
  const emotionBreakdown = useMemo(() => {
    return calculateEmotionBreakdown(accountTrades);
  }, [accountTrades]);

  // Directional (Long vs Short) & Cost (Fee / Funding) Breakdown
  const sidePerformance = useMemo(() => calculateSidePerformance(accountTrades), [accountTrades]);
  const costSummary = useMemo(() => calculateCostSummary(accountTrades), [accountTrades]);
  const assetPerformance = useMemo(() => calculateAssetPerformance(accountTrades), [accountTrades]);
  const profitTarget = dailyProfitTargetAmount(activeAccount?.rules, activeAccount?.initialBalance ?? 0);
  const lossLimit = dailyLossLimit(activeAccount?.rules, activeAccount?.initialBalance ?? 0);

  // Clean Edge (Actual vs No Mistakes), 4-Quadrant Execution Matrix & Day-of-Week Performance
  const cleanEdge = useMemo(() => calculateCleanEdgeComparison(accountTrades), [accountTrades]);
  const executionMatrix = useMemo(() => calculateExecutionMatrix(accountTrades), [accountTrades]);
  const weekdayChartData = useMemo(() => {
    const weekdayLabels: Record<WeekdayKey, string> = {
      mon: t("weekday_mon"),
      tue: t("weekday_tue"),
      wed: t("weekday_wed"),
      thu: t("weekday_thu"),
      fri: t("weekday_fri"),
      sat: t("weekday_sat"),
      sun: t("weekday_sun"),
    };
    const buckets = calculateDayOfWeekPerformance(accountTrades, {
      tz: tradingDay.tz,
      resetOverride,
    });
    return buckets
      .filter((b) => (b.dayKey !== "sat" && b.dayKey !== "sun") || b.tradeCount > 0)
      .map((b) => ({
        ...b,
        label: weekdayLabels[b.dayKey],
      }));
  }, [accountTrades, tradingDay.tz, resetOverride, t]);

  // Summary Stats
  const summaryStats = useMemo(() => {
    let netPnl = 0;
    let wins = 0;
    let losses = 0;
    accountTrades.forEach(t => {
      netPnl += t.pnl;
      if (t.result === "Win") wins++;
      else if (t.result === "Loss") losses++;
    });
    // P3: one win-rate definition (@/lib/stats, break-even excluded); integer display as before.
    const winRate = Math.round(statsWinRate(accountTrades));
    return { netPnl, wins, losses, winRate, totalTrades: accountTrades.length };
  }, [accountTrades]);

  // AI Coach Quick Diagnosis Banner
  const quickCoachDiagnosis = useMemo(() => {
    if (accountTrades.length === 0) return null;
    if (extendedStats.currentStreak.type === "Win" && extendedStats.currentStreak.count >= 5) {
      return {
        icon: Flame,
        badge: t('badge_win_streak'),
        badgeColor: "bg-amber-500/20 text-amber-400 border-amber-500/30",
        containerBg: "bg-amber-500/10 border-amber-500/20",
        text: t('text_win_streak', { count: extendedStats.currentStreak.count })
      };
    }
    if (extendedStats.currentStreak.type === "Loss" && extendedStats.currentStreak.count >= 2) {
      return {
        icon: AlertTriangle,
        badge: t('badge_loss_streak'),
        badgeColor: "bg-rose-500/20 text-rose-400 border-rose-500/30",
        containerBg: "bg-rose-500/10 border-rose-500/20",
        text: t('text_loss_streak', { count: extendedStats.currentStreak.count })
      };
    }
    if (mistakeLeakage.costliestMistake && mistakeLeakage.leakageList.length > 0 && mistakeLeakage.leakageList[0].totalLoss > 0) {
      const topLoss = mistakeLeakage.leakageList[0];
      return {
        icon: ShieldAlert,
        badge: t('badge_leak_warning'),
        badgeColor: "bg-rose-500/20 text-rose-400 border-rose-500/30",
        containerBg: "bg-rose-500/10 border-rose-500/20",
        text: t('text_leak_warning', { mistake: topLoss.mistake, amount: fmt.money(topLoss.totalLoss, { decimals: 0, withSymbol: false }), count: topLoss.lossCount })
      };
    }
    return {
      icon: Zap,
      badge: t('badge_good_discipline'),
      badgeColor: "bg-emerald-500/20 text-emerald-400 border-emerald-500/30",
      containerBg: "bg-emerald-500/10 border-emerald-500/20",
      text: t('text_good_discipline', { winRate: summaryStats.winRate, profitFactor: extendedStats.profitFactor })
    };
  }, [accountTrades.length, extendedStats, mistakeLeakage, summaryStats.winRate, t, fmt]);

  // Emotion Impact
  const emotionData = useMemo(() => {
    const stats: Record<string, number> = {};
    accountTrades.forEach((t) => {
      if (!t.emotion || t.emotion === UNRATED) return; // P4: unrated emotion excluded
      if (!stats[t.emotion]) stats[t.emotion] = 0;
      stats[t.emotion] += t.pnl;
    });

    return Object.keys(stats).map((key) => ({
      name: key,
      value: stats[key],
    })).filter(e => e.value !== 0);
  }, [accountTrades]);

  const absoluteEmotionData = emotionData.map(e => ({
    ...e,
    displayValue: Math.abs(e.value),
    isNegative: e.value < 0
  }));

  // Session Impact - using true assigned session with detectSession fallback
  const sessionData = useMemo(() => {
    const stats: Record<string, { items: Trade[]; total: number; pnl: number }> = {
      "Asian": { items: [], total: 0, pnl: 0 },
      "London": { items: [], total: 0, pnl: 0 },
      "London-NY Overlap": { items: [], total: 0, pnl: 0 },
      "New York": { items: [], total: 0, pnl: 0 }
    };

    accountTrades.forEach((tTrade) => {
      const sessionKey = (tTrade.session && stats[tTrade.session])
        ? tTrade.session
        : detectSession(tTrade.date);
      
      if (!stats[sessionKey]) {
        stats[sessionKey] = { items: [], total: 0, pnl: 0 };
      }
      stats[sessionKey].total += 1;
      stats[sessionKey].pnl += tTrade.pnl;
      stats[sessionKey].items.push(tTrade);
    });

    return Object.keys(stats)
      .filter(key => stats[key].total > 0)
      .map((key) => {
        let nameTranslated = key;
        if (key === "Asian") nameTranslated = t('asian_session');
        else if (key === "London") nameTranslated = t('london_session');
        else if (key === "New York") nameTranslated = t('ny_session');
        else if (key === "London-NY Overlap") nameTranslated = "London-NY Overlap";
        return {
          name: nameTranslated,
          winRate: Math.round(statsWinRate(stats[key].items)),
          pnl: stats[key].pnl,
          total: stats[key].total
        };
      });
  }, [accountTrades, t]);

  const COLORS = ['#10b981', '#3b82f6', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899'];

  return (
    <div className="space-y-8 max-w-7xl mx-auto pb-10">
      <TradesLoadBanner />
      {/* Header, Sub-tab Switcher & Filter Bar */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <motion.div initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }}>
            <h2 className="text-3xl font-bold tracking-tight text-white flex items-center gap-2">
              <Activity className="w-8 h-8 text-blue-500" />
              {t('analytics')}
            </h2>
            <p className="mt-1 text-sm text-gray-400">
              {t('deep_dive')}
            </p>
          </motion.div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Timeframe Filter Pills (scoped to Statistics tab) */}
            {activeTab === "overview" && activeAccount && (
              <div className="flex items-center p-1 rounded-2xl bg-gray-900/80 border border-white/10 text-xs font-semibold">
                {[
                  { id: "all", label: t('filter_all') },
                  { id: "30days", label: t('filter_30days') },
                  { id: "month", label: t('filter_month') },
                  { id: "week", label: t('filter_week') }
                ].map((tf) => (
                  <button
                    key={tf.id}
                    type="button"
                    onClick={() => setTimeframe(tf.id as TimeframeFilter)}
                    className={clsx(
                      "px-2 sm:px-3 py-1.5 rounded-xl transition-all cursor-pointer",
                      timeframe === tf.id
                        ? "bg-indigo-600 text-white shadow-md shadow-indigo-500/25 font-bold"
                        : "text-gray-400 hover:text-white"
                    )}
                  >
                    {tf.label}
                  </button>
                ))}
              </div>
            )}

            <button
              type="button"
              onClick={() => setIsAICoachOpen(true)}
              className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-gradient-to-r from-indigo-600 via-purple-600 to-pink-600 text-white text-xs font-bold shadow-lg shadow-indigo-500/25 hover:opacity-95 transition-all w-fit cursor-pointer"
            >
              <Sparkles className="h-4 w-4" />
              {t('btn_ai_coach')}
            </button>
          </div>
        </div>

        {/* Minimalist Segmented Sub-Tab Bar: Statistics vs Monte Carlo Simulator */}
        <div
          role="tablist"
          aria-label={t('tabs_aria')}
          className="inline-flex items-center p-1 rounded-xl bg-gray-900/80 border border-white/10 gap-1"
        >
          <button
            type="button"
            role="tab"
            id="analytics-tab-overview"
            aria-selected={activeTab === "overview"}
            aria-controls="analytics-panel-overview"
            onClick={() => handleTabChange("overview")}
            className={clsx(
              "inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer",
              activeTab === "overview"
                ? "bg-white/10 text-white border border-white/10 shadow-sm"
                : "text-gray-400 hover:text-white border border-transparent"
            )}
          >
            <BarChart2 className="w-4 h-4 text-blue-400" />
            <span>{t('tab_overview')}</span>
          </button>
          <button
            type="button"
            role="tab"
            id="analytics-tab-simulator"
            aria-selected={activeTab === "simulator"}
            aria-controls="analytics-panel-simulator"
            onClick={() => handleTabChange("simulator")}
            className={clsx(
              "inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer",
              activeTab === "simulator"
                ? "bg-white/10 text-white border border-white/10 shadow-sm"
                : "text-gray-400 hover:text-white border border-transparent"
            )}
          >
            <Dice5 className="w-4 h-4 text-amber-400" />
            <span>{t('tab_simulator')}</span>
          </button>
        </div>
      </div>

      {activeTab === "simulator" ? (
        <div role="tabpanel" id="analytics-panel-simulator" aria-labelledby="analytics-tab-simulator">
          <SimulatorWorkspace />
        </div>
      ) : !activeAccount ? (
        <div role="tabpanel" id="analytics-panel-overview" aria-labelledby="analytics-tab-overview" className="flex h-full items-center justify-center">
          <motion.div
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            className="text-center py-20 bg-gray-900/50 p-10 rounded-lg border border-white/10"
          >
            <BarChart2 className="w-12 h-12 text-blue-500 mx-auto mb-4 opacity-50" />
            <h2 className="text-2xl font-bold text-white mb-2">{t('analytics_not_available')}</h2>
            <p className="text-gray-400 max-w-sm mx-auto">{t('please_create_account')}</p>
          </motion.div>
        </div>
      ) : (
        <div role="tabpanel" id="analytics-panel-overview" aria-labelledby="analytics-tab-overview" className="space-y-8">
      {/* AI Coach Insight Callout Banner */}
      {quickCoachDiagnosis && (
        <motion.div
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          className={clsx(
            "p-4 rounded-lg border flex items-center justify-between gap-4",
            quickCoachDiagnosis.containerBg
          )}
        >
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-2xl bg-black/20 text-white shrink-0">
              <quickCoachDiagnosis.icon className="w-5 h-5" />
            </div>
            <div className="space-y-0.5">
              <span className={clsx("text-[10px] uppercase font-bold px-2 py-0.5 rounded-full border", quickCoachDiagnosis.badgeColor)}>
                {quickCoachDiagnosis.badge}
              </span>
              <p className="text-sm font-medium text-gray-200 mt-1">
                {quickCoachDiagnosis.text}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsAICoachOpen(true)}
            className="text-xs font-semibold text-indigo-300 hover:text-indigo-200 underline whitespace-nowrap cursor-pointer shrink-0 hidden sm:block"
          >
            {t('view_deep_analytics')}
          </button>
        </motion.div>
      )}
      
      {accountTrades.length === 0 ? (
        <motion.div 
          initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}
          className="rounded-lg bg-gray-900/50 border border-white/10 p-12 text-center"
        >
          <div className="p-4 bg-white/5 rounded-full inline-block mb-4">
            <BarChart2 className="w-8 h-8 text-gray-400" />
          </div>
          <h3 className="text-lg font-semibold text-white mb-2">{t('not_enough_data')}</h3>
          <p className="text-gray-400 max-w-sm mx-auto">{t('start_journaling')}</p>
        </motion.div>
      ) : (
        <motion.div 
          variants={containerVariants}
          initial="hidden"
          animate="show"
          className="space-y-6"
        >
          {/* Row 1: Core Performance KPIs */}
          <motion.div variants={itemVariants} className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {/* 1. Net PnL */}
            <div className="bg-gray-900/50 border border-white/10 p-3 sm:p-6 rounded-lg">
              <p className="text-gray-400 text-xs font-semibold uppercase tracking-wider mb-1">{t('net_pnl')}</p>
              <h3 className={`text-lg sm:text-2xl font-bold font-mono ${summaryStats.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {fmt.money(summaryStats.netPnl, { sign: "always" })}
              </h3>
              <p className="text-[11px] text-gray-400 mt-1 sm:truncate">
                {t('profit_loss_summary', {
                  profit: fmt.money(extendedStats.grossProfit, { decimals: 0, withSymbol: false }),
                  loss: fmt.money(extendedStats.grossLoss, { decimals: 0, withSymbol: false }),
                })}
              </p>
            </div>

            {/* 2. Win Rate & Trade Count */}
            <div className="bg-gray-900/50 border border-white/10 p-3 sm:p-6 rounded-lg">
              <p className="text-gray-400 text-xs font-semibold uppercase tracking-wider mb-1">{t('win_rate')}</p>
              <h3 className="text-lg sm:text-2xl font-bold font-mono text-white">{summaryStats.winRate}%</h3>
              <p className="text-[11px] text-gray-400 mt-1 sm:truncate">
                {t('trades_count_summary', { wins: summaryStats.wins, losses: summaryStats.losses, total: summaryStats.totalTrades })}
              </p>
              <p className="text-[10px] text-gray-500 mt-0.5">{tStats("winRateExcludesBE")}</p>
            </div>

            {/* 3. Max Win / Max Loss */}
            <div className="bg-gray-900/50 border border-white/10 p-3 sm:p-6 rounded-lg">
              <p className="text-gray-400 text-xs font-semibold uppercase tracking-wider mb-1">Max Win / Max Loss</p>
              <h3 className="text-lg sm:text-2xl font-bold font-mono text-white flex flex-wrap sm:flex-nowrap items-center gap-1 mt-1 truncate">
                <span className="text-emerald-400">{fmt.money(extendedStats.maxWinTrade, { decimals: 0, sign: "always" })}</span>
                <span className="text-gray-600">/</span>
                <span className="text-rose-400">{fmt.money(-Math.abs(extendedStats.maxLossTrade), { decimals: 0, sign: "always" })}</span>
              </h3>
              <p className="text-[11px] text-gray-400 mt-1 sm:truncate">
                {t('best_worst_trade')}
              </p>
            </div>

            {/* 4. Max Historical Drawdown */}
            <div className="bg-gray-900/50 border border-white/10 p-3 sm:p-6 rounded-lg">
              <div className="flex items-center justify-between mb-1">
                <p className="text-gray-400 text-xs font-semibold uppercase tracking-wider">{t('max_hist_drawdown')}</p>
                <ShieldAlert className="w-4 h-4 text-rose-400" />
              </div>
              <h3 className="text-lg sm:text-2xl font-bold font-mono text-rose-400 mt-1">
                {fmt.money(-Math.abs(extendedStats.maxHistoricalDrawdown.dollar), { decimals: 0, sign: "always" })}
              </h3>
              <p className="text-[11px] text-gray-400 mt-1 sm:truncate">
                {t('drawdown_depth', { percent: extendedStats.maxHistoricalDrawdown.percent })}
              </p>
            </div>
          </motion.div>

          {/* Row 3: Multi-View Capital Chart (col-span-1 lg:col-span-2) */}
          <motion.div variants={itemVariants} className="col-span-1 lg:col-span-2 rounded-lg bg-gray-900/50 border border-white/10 p-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
              <div className="flex items-center gap-3">
                <div className={clsx(
                  "p-2.5 rounded-2xl",
                  chartViewMode === "equity" ? "bg-emerald-500/20 text-emerald-400" :
                  chartViewMode === "drawdown" ? "bg-rose-500/20 text-rose-400" :
                  "bg-indigo-500/20 text-indigo-400"
                )}>
                  {chartViewMode === "equity" && <TrendingUp className="w-5 h-5" />}
                  {chartViewMode === "drawdown" && <TrendingDown className="w-5 h-5" />}
                  {chartViewMode === "daily" && <Calendar className="w-5 h-5" />}
                </div>
                <div>
                  <h2 className="text-xl font-bold text-white flex items-center gap-2">
                    {chartViewMode === "equity" && t('chart_equity_title')}
                    {chartViewMode === "drawdown" && t('chart_dd_title')}
                    {chartViewMode === "daily" && t('chart_daily_title')}
                  </h2>
                  <p className="text-xs text-gray-400">
                    {chartViewMode === "equity" && t('chart_equity_desc')}
                    {chartViewMode === "drawdown" && t('chart_dd_desc')}
                    {chartViewMode === "daily" && t('chart_daily_desc')}
                  </p>
                </div>
              </div>

              {/* Tab pills */}
              <div className="flex items-center p-1 rounded-2xl bg-gray-950/60 border border-white/10 text-xs font-semibold self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => setChartViewMode("equity")}
                  className={clsx(
                    "px-3 py-1.5 rounded-xl transition-all cursor-pointer flex items-center gap-1.5",
                    chartViewMode === "equity"
                      ? "bg-emerald-600 text-white shadow-md shadow-emerald-500/25 font-bold"
                      : "text-gray-400 hover:text-white"
                  )}
                >
                  <TrendingUp className="w-3.5 h-3.5" />
                  {t('tab_equity')}
                </button>
                <button
                  type="button"
                  onClick={() => setChartViewMode("drawdown")}
                  className={clsx(
                    "px-3 py-1.5 rounded-xl transition-all cursor-pointer flex items-center gap-1.5",
                    chartViewMode === "drawdown"
                      ? "bg-rose-600 text-white shadow-md shadow-rose-500/25 font-bold"
                      : "text-gray-400 hover:text-white"
                  )}
                >
                  <TrendingDown className="w-3.5 h-3.5" />
                  {t('tab_dd')}
                </button>
                <button
                  type="button"
                  onClick={() => setChartViewMode("daily")}
                  className={clsx(
                    "px-3 py-1.5 rounded-xl transition-all cursor-pointer flex items-center gap-1.5",
                    chartViewMode === "daily"
                      ? "bg-indigo-600 text-white shadow-md shadow-indigo-500/25 font-bold"
                      : "text-gray-400 hover:text-white"
                  )}
                >
                  <Calendar className="w-3.5 h-3.5" />
                  {t('tab_daily')}
                </button>
              </div>
            </div>

            <div className="h-80 w-full" data-testid="equity-chart-container">
              <ResponsiveContainer width="100%" height="100%">
                {chartViewMode === "equity" ? (
                  equityComparison.hasAnyMistake ? (
                    <ComposedChart data={equityData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                      <defs>
                        <linearGradient id="colorBalance" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#10b981" stopOpacity={0.3}/>
                          <stop offset="95%" stopColor="#10b981" stopOpacity={0}/>
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#ffffff10" vertical={false} />
                      <XAxis dataKey="date" stroke="#9ca3af" fontSize={12} tickLine={false} axisLine={false} dy={10} />
                      <YAxis stroke="#9ca3af" fontSize={12} tickLine={false} axisLine={false} dx={-10} domain={['auto', 'auto']} tickFormatter={(value) => fmt.money(Number(value), { decimals: 0 })} />
                      <RechartsTooltip
                        content={({ active, payload, label }: any) => {
                          if (!active || !payload || payload.length === 0) return null;
                          const item = payload[0]?.payload;
                          if (!item) return null;
                          return (
                            <div className="rounded-lg bg-gray-900/95 border border-white/10 p-3 text-xs shadow-xl space-y-1.5">
                              <p className="text-gray-400 font-medium">{label}</p>
                              <div className="flex items-center justify-between gap-4">
                                <span className="text-emerald-300">{t("equity_actual_label")}</span>
                                <span className="font-mono font-bold text-white">
                                  {fmt.money(Number(item.balance), { decimals: 0 })}
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-4">
                                <span className="text-sky-300">{t("equity_clean_label")}</span>
                                <span className="font-mono font-bold text-sky-300">
                                  {fmt.money(Number(item.cleanBalance), { decimals: 0 })}
                                </span>
                              </div>
                              <div className="flex items-center justify-between gap-4 pt-1 border-t border-white/10">
                                <span className="text-gray-400">{t("equity_gap_label")}</span>
                                <span
                                  className={clsx(
                                    "font-mono font-bold",
                                    Number(item.gap) < 0 ? "text-rose-400" : Number(item.gap) > 0 ? "text-amber-300" : "text-gray-300",
                                  )}
                                >
                                  {fmt.money(Number(item.gap), { decimals: 0, sign: "always" })}
                                </span>
                              </div>
                            </div>
                          );
                        }}
                      />
                      <Legend wrapperStyle={{ paddingTop: "10px", fontSize: "12px" }} />
                      <Area
                        type="monotone"
                        dataKey="balance"
                        name={t("equity_actual_label")}
                        stroke="#10b981"
                        strokeWidth={3}
                        fillOpacity={1}
                        fill="url(#colorBalance)"
                      />
                      <Line
                        type="monotone"
                        dataKey="cleanBalance"
                        name={t("equity_clean_label")}
                        stroke="#38bdf8"
                        strokeWidth={2.5}
                        strokeDasharray="6 4"
                        dot={false}
                      />
                    </ComposedChart>
                  ) : (
                    <AreaChart data={equityData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                      <defs>
                        <linearGradient id="colorBalance" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#10b981" stopOpacity={0.3}/>
                          <stop offset="95%" stopColor="#10b981" stopOpacity={0}/>
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#ffffff10" vertical={false} />
                      <XAxis dataKey="date" stroke="#9ca3af" fontSize={12} tickLine={false} axisLine={false} dy={10} />
                      <YAxis stroke="#9ca3af" fontSize={12} tickLine={false} axisLine={false} dx={-10} domain={['auto', 'auto']} tickFormatter={(value) => fmt.money(Number(value), { decimals: 0 })} />
                      <RechartsTooltip 
                        contentStyle={{ backgroundColor: '#111827E6', backdropFilter: 'blur(12px)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '1rem', color: '#fff', boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)' }}
                        itemStyle={{ color: '#10b981', fontWeight: 'bold' }}
                        formatter={(value: any) => [fmt.money(Number(value), { decimals: 0 }), t('balance')]}
                      />
                      <Area type="monotone" dataKey="balance" stroke="#10b981" strokeWidth={3} fillOpacity={1} fill="url(#colorBalance)" />
                    </AreaChart>
                  )
                ) : chartViewMode === "drawdown" ? (
                  <AreaChart data={drawdownData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="colorDrawdown" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#ef4444" stopOpacity={0.4}/>
                        <stop offset="95%" stopColor="#ef4444" stopOpacity={0.05}/>
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff10" vertical={false} />
                    <XAxis dataKey="formattedDate" stroke="#9ca3af" fontSize={12} tickLine={false} axisLine={false} dy={10} />
                    <YAxis stroke="#9ca3af" fontSize={12} tickLine={false} axisLine={false} dx={-10} tickFormatter={(value) => `${value}%`} />
                    <RechartsTooltip 
                      contentStyle={{ backgroundColor: '#111827E6', backdropFilter: 'blur(12px)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '1rem', color: '#fff' }}
                      formatter={(_val: any, _name: any, props: any) => {
                        const item = props?.payload;
                        const ddDollar = fmt.money(-Math.abs(Number(item?.drawdownDollar || 0)), { decimals: 0 });
                        return [
                          `-${item?.drawdownPercent || 0}% (${ddDollar})`,
                          t('tip_drawdown')
                        ];
                      }}
                    />
                    <Area type="monotone" dataKey="underwaterPercent" stroke="#ef4444" strokeWidth={2.5} fillOpacity={1} fill="url(#colorDrawdown)" />
                  </AreaChart>
                ) : (
                  <BarChart data={dailyPnLData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff10" vertical={false} />
                    <XAxis dataKey="formattedDate" stroke="#9ca3af" fontSize={12} tickLine={false} axisLine={false} dy={10} />
                    <YAxis stroke="#9ca3af" fontSize={12} tickLine={false} axisLine={false} dx={-10} tickFormatter={(value) => fmt.money(Number(value), { decimals: 0 })} />
                    <RechartsTooltip 
                      cursor={{ fill: '#ffffff05' }}
                      contentStyle={{ backgroundColor: '#111827E6', backdropFilter: 'blur(12px)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '1rem', color: '#fff' }}
                      formatter={(value: any, _name: any, props: any) => {
                        const item = props?.payload;
                        const val = Number(value);
                        return [
                          t('tip_trades_breakdown', { amount: fmt.money(val, { decimals: 0, sign: "always" }), count: item?.tradeCount, wins: item?.wins, losses: item?.losses }),
                          t('tip_daily_pnl')
                        ];
                      }}
                    />
                    {profitTarget !== null && (
                      <ReferenceLine y={profitTarget} stroke="#10b981" strokeDasharray="6 4" ifOverflow="extendDomain" />
                    )}
                    {lossLimit !== null && (
                      <ReferenceLine y={-lossLimit} stroke="#f43f5e" strokeDasharray="6 4" ifOverflow="extendDomain" />
                    )}
                    <Bar dataKey="pnl" radius={[4, 4, 0, 0]}>
                      {dailyPnLData.map((entry, index) => (
                        <Cell key={`daily-cell-${index}`} fill={entry.pnl >= 0 ? '#10b981' : '#ef4444'} />
                      ))}
                    </Bar>
                  </BarChart>
                )}
              </ResponsiveContainer>
            </div>
            {chartViewMode === "equity" && equityComparison.hasAnyMistake && executionMatrix.unratedCount > 0 && (
              <p data-testid="equity-unrated-note" className="mt-2 text-xs text-gray-500">
                {t("equity_unrated_note", { count: executionMatrix.unratedCount })}
              </p>
            )}
          </motion.div>

          {/* Row 2: Deep Strategy KPIs */}
          <motion.div variants={itemVariants} className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {/* 5. Profit Factor */}
            <div className="bg-gray-900/50 border border-white/10 p-3 sm:p-6 rounded-lg relative overflow-hidden">
              <div className="flex items-center justify-between mb-1">
                <p className="text-gray-400 text-xs font-semibold uppercase tracking-wider">Profit Factor</p>
                <Scale className={clsx("w-4 h-4", extendedStats.profitFactor >= 2 ? "text-emerald-400" : extendedStats.profitFactor >= 1.5 ? "text-blue-400" : "text-amber-400")} />
              </div>
              <h3 className={clsx("text-lg sm:text-2xl font-bold font-mono mt-1", extendedStats.profitFactor >= 1.5 ? "text-emerald-400" : extendedStats.profitFactor >= 1 ? "text-amber-400" : "text-rose-400")}>
                {extendedStats.isProfitFactorInfinite ? "∞ (Max)" : extendedStats.profitFactor}
              </h3>
              <p className="text-[11px] text-gray-400 mt-1 sm:truncate">
                {extendedStats.profitFactor >= 2.0 ? t('pf_grade_elite') : extendedStats.profitFactor >= 1.3 ? t('pf_grade_good') : t('pf_grade_tighten')}
              </p>
            </div>

            {/* 6. Average R-Multiple */}
            <div className="bg-gray-900/50 border border-white/10 p-3 sm:p-6 rounded-lg">
              <div className="flex items-center justify-between mb-1">
                <p className="text-gray-400 text-xs font-semibold uppercase tracking-wider">Avg R-Multiple</p>
                <Compass className="w-4 h-4 text-indigo-400" />
              </div>
              <h3 className={clsx("text-lg sm:text-2xl font-bold font-mono mt-1", extendedStats.avgR >= 0 ? "text-emerald-400" : "text-rose-400")}>
                {extendedStats.avgR >= 0 ? `+${extendedStats.avgR}R` : `${extendedStats.avgR}R`}
              </h3>
              <p className="text-[11px] text-gray-400 mt-1 sm:truncate">
                {t('avg_win_loss_r', { winR: extendedStats.avgWinR, lossR: extendedStats.avgLossR })}
              </p>
            </div>

            {/* 7. Max Streaks */}
            <div className="bg-gray-900/50 border border-white/10 p-3 sm:p-6 rounded-lg">
              <div className="flex items-center justify-between mb-1">
                <p className="text-gray-400 text-xs font-semibold uppercase tracking-wider">{t('win_loss_streaks')}</p>
                <Flame className="w-4 h-4 text-orange-400" />
              </div>
              <h3 className="text-lg sm:text-2xl font-bold font-mono text-white flex items-center gap-1.5 mt-1">
                <span className="text-emerald-400">+{extendedStats.maxConsecutiveWins}</span>
                <span className="text-gray-600">/</span>
                <span className="text-rose-400">-{extendedStats.maxConsecutiveLosses}</span>
              </h3>
              <p className="text-[11px] text-gray-400 mt-1 sm:truncate">
                {extendedStats.currentStreak.type === "Win" ? t('streak_current_win', { count: extendedStats.currentStreak.count }) : extendedStats.currentStreak.type === "Loss" ? t('streak_current_loss', { count: extendedStats.currentStreak.count }) : t('streak_none')}
              </p>
            </div>

            {/* 8. Mathematical Expectancy */}
            <div className="bg-gray-900/50 border border-white/10 p-3 sm:p-6 rounded-lg">
              <div className="flex items-center justify-between mb-1">
                <p className="text-gray-400 text-xs font-semibold uppercase tracking-wider">{t('expectancy_per_trade')}</p>
                <Award className="w-4 h-4 text-purple-400" />
              </div>
              <h3 className={clsx("text-lg sm:text-2xl font-bold font-mono mt-1", extendedStats.expectancyDollar >= 0 ? "text-purple-400" : "text-rose-400")}>
                {fmt.money(extendedStats.expectancyDollar, { sign: "always" })}
              </h3>
              <p className="text-[11px] text-gray-400 mt-1 sm:truncate">
                {t('expectancy_equiv', { r: extendedStats.expectancyR >= 0 ? `+${extendedStats.expectancyR}R` : `${extendedStats.expectancyR}R` })}
              </p>
            </div>
          </motion.div>

          {/* Row 2b: Long vs Short & Trading Costs (Fees / Funding) */}
          <motion.div variants={itemVariants} className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Long vs Short */}
            <div className="bg-gray-900/50 border border-white/10 p-5 rounded-lg space-y-3">
              <div>
                <h3 className="text-base font-bold text-white">{t("side_section_title")}</h3>
                <p className="text-xs text-gray-400">{t("side_section_desc")}</p>
              </div>
              {sidePerformance.long.count === 0 && sidePerformance.short.count === 0 ? (
                <p className="text-xs text-gray-400">{t("side_no_data")}</p>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
                    <div className="flex items-center justify-between text-xs text-emerald-300 font-semibold mb-1">
                      <span>{t("side_long")}</span>
                      <span>{t("trades_count_unit", { count: sidePerformance.long.count })}</span>
                    </div>
                    <div className="text-lg font-bold font-mono text-white">
                      {sidePerformance.long.winRate}%
                    </div>
                    <div className={clsx("text-xs font-mono font-semibold mt-0.5", sidePerformance.long.netPnl >= 0 ? "text-emerald-400" : "text-rose-400")}>
                      {fmt.money(sidePerformance.long.netPnl, { sign: "always" })}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/20">
                    <div className="flex items-center justify-between text-xs text-rose-300 font-semibold mb-1">
                      <span>{t("side_short")}</span>
                      <span>{t("trades_count_unit", { count: sidePerformance.short.count })}</span>
                    </div>
                    <div className="text-lg font-bold font-mono text-white">
                      {sidePerformance.short.winRate}%
                    </div>
                    <div className={clsx("text-xs font-mono font-semibold mt-0.5", sidePerformance.short.netPnl >= 0 ? "text-emerald-400" : "text-rose-400")}>
                      {fmt.money(sidePerformance.short.netPnl, { sign: "always" })}
                    </div>
                  </div>
                </div>
              )}
              {sidePerformance.unspecifiedCount > 0 && (
                <p className="text-xs text-gray-500">
                  {t("side_unspecified_note", { count: sidePerformance.unspecifiedCount })}
                </p>
              )}
            </div>

            {/* Trading Costs & Funding */}
            <div className="bg-gray-900/50 border border-white/10 p-5 rounded-lg space-y-3">
              <div>
                <h3 className="text-base font-bold text-white">{t("costs_section_title")}</h3>
                <p className="text-xs text-gray-400">{t("costs_section_desc")}</p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3 rounded-lg bg-white/5 border border-white/10">
                  <p className="text-xs text-gray-400">{t("costs_gross_pnl")}</p>
                  <p className={clsx("text-base font-bold font-mono mt-1", costSummary.totalGrossPnl >= 0 ? "text-emerald-400" : "text-rose-400")}>
                    {fmt.money(costSummary.totalGrossPnl, { sign: "always" })}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-white/5 border border-white/10">
                  <p className="text-xs text-gray-400">{t("costs_total_fees")}</p>
                  <p className="text-base font-bold font-mono text-rose-400 mt-1">
                    {costSummary.totalFees > 0 ? fmt.money(-costSummary.totalFees, { sign: "always" }) : fmt.money(0)}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-white/5 border border-white/10">
                  <p className="text-xs text-gray-400">{t("costs_total_funding")}</p>
                  <p className={clsx("text-base font-bold font-mono mt-1", costSummary.totalFunding > 0 ? "text-emerald-400" : costSummary.totalFunding < 0 ? "text-rose-400" : "text-gray-300")}>
                    {costSummary.totalFunding !== 0 ? fmt.money(costSummary.totalFunding, { sign: "always" }) : fmt.money(0)}
                  </p>
                </div>
              </div>
              <p className="text-xs text-gray-500">
                {t("costs_tracked_count", { count: costSummary.tradesWithCostData })}
              </p>
            </div>
          </motion.div>

          {/* Per-asset results; hidden for single-symbol accounts */}
          {assetPerformance.length > 1 && (
            <motion.div variants={itemVariants} data-testid="asset-performance" className="bg-gray-900/50 border border-white/10 p-5 rounded-lg space-y-3">
              <div>
                <h3 className="text-base font-bold text-white">{t("asset_section_title")}</h3>
                <p className="text-xs text-gray-400">{t("asset_section_desc")}</p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs whitespace-nowrap">
                  <thead className="text-gray-400">
                    <tr className="text-right">
                      <th className="py-2 pr-3 text-left font-medium">{t("asset_col_symbol")}</th>
                      <th className="py-2 px-3 font-medium">{t("asset_col_trades")}</th>
                      <th className="py-2 px-3 font-medium">{t("win_rate")}</th>
                      <th className="py-2 px-3 font-medium">{t("asset_col_avg_r")}</th>
                      <th className="py-2 px-3 font-medium">{t("costs_total_fees")}</th>
                      <th className="py-2 pl-3 font-medium">{t("net_pnl")}</th>
                    </tr>
                  </thead>
                  <tbody className="font-mono text-gray-200">
                    {assetPerformance.map((row) => (
                      <tr key={row.asset} data-testid={`asset-row-${row.asset}`} className="border-t border-white/5 text-right">
                        <td className="py-2 pr-3 text-left font-semibold text-white">{row.asset}</td>
                        <td className="py-2 px-3">{row.count}</td>
                        <td className="py-2 px-3">{row.winRate}%</td>
                        <td className="py-2 px-3">{row.avgR === null ? EMPTY_VALUE : formatR(row.avgR)}</td>
                        <td className="py-2 px-3">{fmt.money(row.totalFees)}</td>
                        <td className={clsx("py-2 pl-3 font-bold", row.netPnl >= 0 ? "text-emerald-400" : "text-rose-400")}>
                          {fmt.money(row.netPnl, { sign: "always" })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </motion.div>
          )}

          {/* Row 2c: Clean Edge (Actual vs No Mistakes) & Day-of-Week Performance */}
          <motion.div variants={itemVariants} className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Clean Edge vs Actual Card */}
            <div
              data-testid="clean-edge-card"
              className="bg-gray-900/50 border border-white/10 p-5 rounded-lg flex flex-col justify-between gap-4"
            >
              <div>
                <h3 className="text-base font-bold text-white">{t("clean_edge_title")}</h3>
                <p className="text-xs text-gray-400">{t("clean_edge_desc")}</p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="p-3.5 rounded-lg bg-white/5 border border-white/10">
                  <p className="text-xs text-gray-400 font-medium">{t("clean_edge_actual")}</p>
                  <p
                    className={clsx(
                      "text-base sm:text-xl font-bold font-mono mt-1",
                      cleanEdge.actualPnl >= 0 ? "text-emerald-400" : "text-rose-400",
                    )}
                  >
                    {fmt.money(cleanEdge.actualPnl, { sign: "always" })}
                  </p>
                  <p className="text-xs text-gray-400 mt-1">
                    {t("clean_edge_stats", {
                      winRate: cleanEdge.actualWinRate,
                      count: cleanEdge.totalTrades,
                    })}
                  </p>
                </div>

                <div className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
                  <p className="text-xs text-emerald-300 font-medium">
                    {t("clean_edge_without_mistakes")}
                  </p>
                  <p
                    className={clsx(
                      "text-base sm:text-xl font-bold font-mono mt-1",
                      cleanEdge.cleanPnl >= 0 ? "text-emerald-400" : "text-rose-400",
                    )}
                  >
                    {fmt.money(cleanEdge.cleanPnl, { sign: "always" })}
                  </p>
                  <p className="text-xs text-gray-300 mt-1">
                    {t("clean_edge_stats", {
                      winRate: cleanEdge.cleanWinRate,
                      count: cleanEdge.cleanTradesCount,
                    })}
                  </p>
                </div>
              </div>

              {cleanEdge.mistakeTradesCount === 0 ? (
                <p className="text-xs text-emerald-300/90 bg-emerald-500/10 border border-emerald-500/20 rounded-md px-3 py-2">
                  {t("clean_edge_no_mistakes")}
                </p>
              ) : (
                <div
                  className={clsx(
                    "flex items-center gap-2 text-xs font-medium rounded-md px-3 py-2 border",
                    cleanEdge.mistakeImpactDollar < 0
                      ? "bg-rose-500/10 border-rose-500/25 text-rose-300"
                      : "bg-amber-500/10 border-amber-500/25 text-amber-300",
                  )}
                >
                  <span className="font-mono font-bold">
                    {fmt.money(cleanEdge.mistakeImpactDollar, { sign: "always" })}
                  </span>
                  <span>
                    {t("clean_edge_impact", { count: cleanEdge.mistakeTradesCount })}
                  </span>
                </div>
              )}
            </div>

            {/* Day-of-Week Bar Chart Card */}
            <div
              data-testid="weekday-performance-card"
              className="bg-gray-900/50 border border-white/10 p-5 rounded-lg flex flex-col gap-3"
            >
              <div>
                <h3 className="text-base font-bold text-white">{t("weekday_title")}</h3>
                <p className="text-xs text-gray-400">{t("weekday_desc")}</p>
              </div>
              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={weekdayChartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff10" vertical={false} />
                    <XAxis
                      dataKey="label"
                      stroke="#9ca3af"
                      fontSize={12}
                      tickLine={false}
                      axisLine={false}
                      dy={6}
                    />
                    <YAxis
                      stroke="#9ca3af"
                      fontSize={12}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(value) => fmt.money(Number(value), { decimals: 0 })}
                    />
                    <RechartsTooltip
                      cursor={{ fill: "#ffffff05" }}
                      contentStyle={{
                        backgroundColor: "#111827E6",
                        border: "1px solid rgba(255,255,255,0.1)",
                        borderRadius: "0.75rem",
                        color: "#fff",
                      }}
                      formatter={(value: any, _name: any, props: any) => {
                        const item = props?.payload;
                        return [
                          t("weekday_tooltip_summary", {
                            amount: fmt.money(Number(value), { sign: "always" }),
                            winRate: item?.winRate ?? 0,
                            count: item?.tradeCount ?? 0,
                          }),
                          t("weekday_tooltip_label"),
                        ];
                      }}
                    />
                    <Bar dataKey="netPnl" radius={[4, 4, 0, 0]} maxBarSize={44}>
                      {weekdayChartData.map((entry) => (
                        <Cell
                          key={`weekday-cell-${entry.dayKey}`}
                          fill={entry.netPnl >= 0 ? "#10b981" : "#ef4444"}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </motion.div>

          {/* Row 2d: 4-Quadrant Execution Matrix (Disciplined vs Lucky) */}
          <motion.div
            variants={itemVariants}
            data-testid="execution-matrix-card"
            className="bg-gray-900/50 border border-white/10 p-5 rounded-lg space-y-4"
          >
            <div>
              <h3 className="text-base font-bold text-white">{t("matrix_title")}</h3>
              <p className="text-xs text-gray-400">{t("matrix_desc")}</p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Top-Left: Disciplined Win */}
              <div
                data-testid="matrix-quadrant-disciplined-win"
                className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-emerald-300">
                    {t("matrix_disciplined_win_title")}
                  </span>
                  <span className="font-mono text-emerald-300/90 bg-emerald-500/15 px-2 py-0.5 rounded-full">
                    {t("matrix_share", { percent: executionMatrix.disciplinedWin.sharePercent })}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-lg font-bold font-mono text-emerald-400">
                    {fmt.money(executionMatrix.disciplinedWin.pnl, { sign: "always" })}
                  </span>
                  <span className="text-xs text-gray-300 font-medium">
                    {t("trades_count_unit", { count: executionMatrix.disciplinedWin.count })}
                  </span>
                </div>
                <p className="text-xs text-gray-400">{t("matrix_disciplined_win_desc")}</p>
              </div>

              {/* Top-Right: Lucky Mistake (highlighted in subtle amber when count > 0) */}
              <div
                data-testid="matrix-quadrant-mistake-win"
                data-warning={executionMatrix.mistakeWin.count > 0 ? "true" : "false"}
                className={clsx(
                  "p-3.5 rounded-lg border space-y-1.5",
                  executionMatrix.mistakeWin.count > 0
                    ? "bg-amber-500/15 border-amber-500/35"
                    : "bg-white/[0.03] border-white/10",
                )}
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span
                    className={clsx(
                      "font-semibold flex items-center gap-1.5",
                      executionMatrix.mistakeWin.count > 0 ? "text-amber-300" : "text-gray-300",
                    )}
                  >
                    {executionMatrix.mistakeWin.count > 0 && (
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
                    )}
                    <span>{t("matrix_mistake_win_title")}</span>
                  </span>
                  <div className="flex items-center gap-1.5">
                    {executionMatrix.mistakeWin.count > 0 && (
                      <span className="font-semibold text-amber-300 bg-amber-500/20 border border-amber-500/30 px-2 py-0.5 rounded-full">
                        {t("matrix_mistake_win_badge")}
                      </span>
                    )}
                    <span
                      className={clsx(
                        "font-mono px-2 py-0.5 rounded-full",
                        executionMatrix.mistakeWin.count > 0
                          ? "text-amber-200 bg-amber-500/20"
                          : "text-gray-400 bg-white/5",
                      )}
                    >
                      {t("matrix_share", { percent: executionMatrix.mistakeWin.sharePercent })}
                    </span>
                  </div>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span
                    className={clsx(
                      "text-lg font-bold font-mono",
                      executionMatrix.mistakeWin.count > 0 ? "text-amber-300" : "text-gray-300",
                    )}
                  >
                    {fmt.money(executionMatrix.mistakeWin.pnl, { sign: "always" })}
                  </span>
                  <span className="text-xs text-gray-300 font-medium">
                    {t("trades_count_unit", { count: executionMatrix.mistakeWin.count })}
                  </span>
                </div>
                <p
                  className={clsx(
                    "text-xs",
                    executionMatrix.mistakeWin.count > 0 ? "text-amber-200/90" : "text-gray-400",
                  )}
                >
                  {t("matrix_mistake_win_desc")}
                </p>
              </div>

              {/* Bottom-Left: Disciplined Loss */}
              <div
                data-testid="matrix-quadrant-disciplined-loss"
                className="p-3.5 rounded-lg bg-sky-500/10 border border-sky-500/20 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-sky-300">
                    {t("matrix_disciplined_loss_title")}
                  </span>
                  <span className="font-mono text-sky-300/90 bg-sky-500/15 px-2 py-0.5 rounded-full">
                    {t("matrix_share", { percent: executionMatrix.disciplinedLoss.sharePercent })}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span
                    className={clsx(
                      "text-lg font-bold font-mono",
                      executionMatrix.disciplinedLoss.pnl < 0 ? "text-sky-300" : "text-gray-300",
                    )}
                  >
                    {fmt.money(executionMatrix.disciplinedLoss.pnl, { sign: "always" })}
                  </span>
                  <span className="text-xs text-gray-300 font-medium">
                    {t("trades_count_unit", { count: executionMatrix.disciplinedLoss.count })}
                  </span>
                </div>
                <p className="text-xs text-gray-400">{t("matrix_disciplined_loss_desc")}</p>
              </div>

              {/* Bottom-Right: Mistake Loss */}
              <div
                data-testid="matrix-quadrant-mistake-loss"
                className="p-3.5 rounded-lg bg-rose-500/10 border border-rose-500/20 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-rose-300">
                    {t("matrix_mistake_loss_title")}
                  </span>
                  <span className="font-mono text-rose-300/90 bg-rose-500/15 px-2 py-0.5 rounded-full">
                    {t("matrix_share", { percent: executionMatrix.mistakeLoss.sharePercent })}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span
                    className={clsx(
                      "text-lg font-bold font-mono",
                      executionMatrix.mistakeLoss.pnl < 0 ? "text-rose-400" : "text-gray-300",
                    )}
                  >
                    {fmt.money(executionMatrix.mistakeLoss.pnl, { sign: "always" })}
                  </span>
                  <span className="text-xs text-gray-300 font-medium">
                    {t("trades_count_unit", { count: executionMatrix.mistakeLoss.count })}
                  </span>
                </div>
                <p className="text-xs text-gray-400">{t("matrix_mistake_loss_desc")}</p>
              </div>
            </div>

            {(executionMatrix.unratedCount > 0 || executionMatrix.breakEvenCount > 0) && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-500">
                {executionMatrix.unratedCount > 0 && (
                  <p data-testid="execution-matrix-unrated-note">
                    {t("matrix_unrated_note", { count: executionMatrix.unratedCount })}
                  </p>
                )}
                {executionMatrix.breakEvenCount > 0 && (
                  <p data-testid="execution-matrix-breakeven-note">
                    {t("matrix_breakeven_note", { count: executionMatrix.breakEvenCount })}
                  </p>
                )}
              </div>
            )}
          </motion.div>

          <motion.div variants={itemVariants}>
            <AutoMistakesCard accountId={activeAccountId} trades={accountTrades} />
          </motion.div>

          <motion.div variants={itemVariants}>
            <TimingEdgeCard trades={accountTrades} history={rawAccountTrades} tz={tradingDay.tz} resetOverride={resetOverride} />
          </motion.div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Row 4: Performance by Session */}
            <motion.div variants={itemVariants} className="col-span-1 rounded-lg bg-gray-900/50 border border-white/10 p-6">
              <div className="flex items-center gap-2 mb-6">
                <div className="p-2 bg-indigo-500/20 rounded-xl">
                  <Activity className="w-5 h-5 text-indigo-400" />
                </div>
                <div>
                  <h2 className="text-xl font-bold text-white">{t('performance_session')}</h2>
                  <p className="text-xs text-gray-400">{t('session_breakdown_desc')}</p>
                </div>
              </div>
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={sessionData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff10" vertical={false} />
                    <XAxis dataKey="name" stroke="#9ca3af" fontSize={12} tickLine={false} axisLine={false} dy={10} />
                    <YAxis yAxisId="left" stroke="#9ca3af" fontSize={12} tickLine={false} axisLine={false} tickFormatter={(value) => fmt.money(Number(value), { decimals: 0 })} />
                    <YAxis yAxisId="right" orientation="right" stroke="#9ca3af" fontSize={12} tickLine={false} axisLine={false} tickFormatter={(value) => `${value}%`} />
                    <RechartsTooltip 
                      contentStyle={{ backgroundColor: '#111827E6', backdropFilter: 'blur(12px)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '1rem', color: '#fff' }}
                    />
                    <Legend wrapperStyle={{ paddingTop: '10px' }} />
                    <Bar yAxisId="left" dataKey="pnl" name={t('net_pnl')} fill="#10b981" radius={[4, 4, 0, 0]} maxBarSize={48}>
                      {sessionData.map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={entry.pnl >= 0 ? '#10b981' : '#ef4444'} />
                      ))}
                    </Bar>
                    <Line yAxisId="right" type="monotone" dataKey="winRate" name={t('win_rate')} stroke="#3b82f6" strokeWidth={3} dot={{ r: 4, fill: '#3b82f6', strokeWidth: 0 }} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </motion.div>

            {/* Row 5: Discipline Impact vs Mistake Leakage (50/50 Side-by-Side) */}
            {/* 5a. Emotion Discipline Comparison */}
            <motion.div variants={itemVariants} className="col-span-1 rounded-lg bg-gray-900/50 border border-white/10 p-6 flex flex-col">
              <div className="flex items-center gap-2 mb-4">
                <div className="p-2 bg-purple-500/20 rounded-xl">
                  <Brain className="w-5 h-5 text-purple-400" />
                </div>
                <div>
                  <h2 className="text-xl font-bold text-white">{t('discipline_vs_emotion')}</h2>
                  <p className="text-xs text-gray-400">{t('discipline_vs_emotion_desc')}</p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 mb-5">
                {/* Calm Box */}
                <div className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
                  <div className="flex items-center justify-between text-xs text-emerald-400 font-semibold mb-1">
                    <span>{t('tag_calm')}</span>
                    <span className="text-[10px] bg-emerald-500/20 px-1.5 py-0.5 rounded-md">{t('trades_count_unit', { count: emotionBreakdown.calm.totalTrades })}</span>
                  </div>
                  <div className="text-xl font-bold font-mono text-white">
                    {emotionBreakdown.calm.winRate}% WR
                  </div>
                  <div className={clsx("text-xs font-mono font-semibold mt-1", emotionBreakdown.calm.netPnl >= 0 ? "text-emerald-400" : "text-rose-400")}>
                    {fmt.money(emotionBreakdown.calm.netPnl, { decimals: 0, sign: "always" })}
                  </div>
                </div>

                {/* Emotional Box */}
                <div className="p-3.5 rounded-lg bg-rose-500/10 border border-rose-500/20">
                  <div className="flex items-center justify-between text-xs text-rose-400 font-semibold mb-1">
                    <span>{t('tag_emotional')}</span>
                    <span className="text-[10px] bg-rose-500/20 px-1.5 py-0.5 rounded-md">{t('trades_count_unit', { count: emotionBreakdown.emotional.totalTrades })}</span>
                  </div>
                  <div className="text-xl font-bold font-mono text-white">
                    {emotionBreakdown.emotional.winRate}% WR
                  </div>
                  <div className={clsx("text-xs font-mono font-semibold mt-1", emotionBreakdown.emotional.netPnl >= 0 ? "text-emerald-400" : "text-rose-400")}>
                    {fmt.money(emotionBreakdown.emotional.netPnl, { decimals: 0, sign: "always" })}
                  </div>
                </div>
              </div>

              {/* Emotion Tag Pills */}
              {absoluteEmotionData.length > 0 ? (
                <div className="space-y-2 mt-auto">
                  <p className="text-xs font-semibold text-gray-400">{t('state_details')}</p>
                  <div className="flex flex-wrap gap-2">
                    {absoluteEmotionData.map((entry, index) => (
                      <div key={entry.name} className="flex items-center gap-2 text-xs text-gray-300 bg-white/5 px-3 py-1.5 rounded-xl border border-white/5">
                        <div className="w-2 h-2 rounded-full" style={{ backgroundColor: entry.isNegative ? '#ef4444' : COLORS[index % COLORS.length] }} />
                        <span className="font-medium">{entry.name}:</span> 
                        <span className={entry.isNegative ? 'text-rose-400 font-bold' : 'text-emerald-400 font-bold'}>
                          {fmt.money(entry.value, { decimals: 0, sign: "always" })}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-gray-500 text-sm italic mt-auto">{t('no_emotion_data')}</p>
              )}
            </motion.div>

            {/* 5b. Mistake Leakage Breakdown */}
            <motion.div variants={itemVariants} className="col-span-1 rounded-lg bg-gray-900/50 border border-white/10 p-6 flex flex-col">
              <div className="flex items-center justify-between gap-2 mb-4">
                <div className="flex items-center gap-2">
                  <div className="p-2 bg-rose-500/20 rounded-xl">
                    <AlertTriangle className="w-5 h-5 text-rose-400" />
                  </div>
                  <div>
                    <h2 className="text-xl font-bold text-white">{t('leakage_title')}</h2>
                    <p className="text-xs text-gray-400">{t('leakage_desc')}</p>
                  </div>
                </div>
                {mistakeLeakage.totalLeaked > 0 && (
                  <span className="px-2.5 py-1 rounded-xl bg-rose-500/20 border border-rose-500/30 text-rose-400 font-mono font-bold text-xs shrink-0">
                    {t('total_lost', { amount: fmt.money(mistakeLeakage.totalLeaked, { decimals: 0, withSymbol: false }) })}
                  </span>
                )}
              </div>

              {mistakeLeakage.leakageList.length > 0 ? (
                <div className="space-y-3 flex-1 overflow-y-auto max-h-80 pr-1">
                  {mistakeLeakage.leakageList.map((item) => {
                    const pctOfTotal = mistakeLeakage.totalLeaked > 0
                      ? Math.min(100, Math.max(8, (item.totalLoss / mistakeLeakage.totalLeaked) * 100))
                      : 0;
                    return (
                      <div key={item.mistake} className="p-3.5 rounded-lg bg-white/5 border border-white/5 space-y-2">
                        <div className="flex items-center justify-between text-sm">
                          <span className="font-semibold text-white flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full bg-rose-500 shrink-0" />
                            {item.mistake}
                          </span>
                          <span className="font-mono font-bold text-rose-400">
                            {fmt.money(-Math.abs(item.totalLoss), { decimals: 0, sign: "always" })}
                          </span>
                        </div>
                        {/* Progress bar */}
                        <div className="w-full bg-white/10 h-1.5 rounded-full overflow-hidden">
                          <div
                            className="bg-gradient-to-r from-rose-500 to-red-600 h-full rounded-full transition-all duration-500"
                            style={{ width: `${pctOfTotal}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-gray-400">
                          <span>{t('leakage_item_stats', { lossCount: item.lossCount, totalCount: item.totalCount, winRate: item.winRate })}</span>
                          <span className={item.netPnl >= 0 ? "text-emerald-400 font-semibold" : "text-rose-400 font-semibold"}>
                            Net: {fmt.money(item.netPnl, { decimals: 0, sign: "always" })}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="flex-1 flex flex-col items-center justify-center py-8 text-center">
                  <div className="p-3 bg-emerald-500/10 rounded-full mb-3 text-emerald-400">
                    <ShieldAlert className="w-6 h-6" />
                  </div>
                  <p className="text-emerald-400 font-semibold text-sm">{t('no_leakage_title')}</p>
                  <p className="text-gray-400 text-xs max-w-xs mt-1">
                    {t('no_leakage_desc')}
                  </p>
                </div>
              )}
            </motion.div>
          </div>
        </motion.div>
      )}
        </div>
      )}

      {/* AI Behavioral Coach Modal */}
      <AICoachModal
        isOpen={isAICoachOpen}
        onClose={() => setIsAICoachOpen(false)}
      />
    </div>
  );
}

export default function AnalyticsPage() {
  return (
    <Suspense fallback={<div className="max-w-7xl mx-auto pb-10"><div className="h-12 w-64 rounded-lg bg-white/5" /></div>}>
      <AnalyticsContent />
    </Suspense>
  );
}
