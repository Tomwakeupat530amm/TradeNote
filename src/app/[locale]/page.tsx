"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { getActiveAccounts, isAccountArchived, useAccountStore } from "@/store/useAccountStore";
import { useTradeStore } from "@/store/useTradeStore";
import { usePayoutStore } from "@/store/usePayoutStore";
import {
  Target,
  ShieldAlert,
  TrendingUp,
  TrendingDown,
  Activity,
  Wallet,
  Percent,
  AlertTriangle,
  Loader2,
  Lock,
  Plus,
  ChevronDown,
  Check,
  ShieldCheck,
} from "lucide-react";
import { motion, Variants } from "framer-motion";
import clsx from "clsx";
import { useLocale, useTranslations } from "next-intl";
import { TodayRiskPanel } from "@/components/TodayRiskPanel";
import { AccountPayoutsModal } from "@/components/AccountPayoutsModal";
import { DashboardRecentTrades } from "@/components/DashboardRecentTrades";
import { MarketSessionsBar } from "@/components/MarketSessionsBar";
import { isRatedForR, rMultiple } from "@/lib/risk";
import { avgR, formatAvgR, winRate as computeWinRate } from "@/lib/stats";
import { accountResetOverride, computeConsistency, computePropRiskSnapshot, resolveBrokerMatch, resolveDrawdownMode } from "@/lib/propRisk";
import { calculateAccount1RRisk } from "@/lib/riskEngine";
import { computeConsistencyGuidance, computeTargetProgress } from "@/lib/dashboardMath";
import { EMPTY_VALUE } from "@/lib/format";
import { useTradingDay } from "@/hooks/useTradingDay";
import { useFormat } from "@/lib/useFormat";
import { TradesLoadBanner } from "@/components/TradesLoadBanner";
import { AccountsRiskOverview } from "@/components/AccountsRiskOverview";
import { WeeklyRule } from "@/components/WeeklyRule";
import { PayoutReadyCard } from "@/components/PayoutReadyCard";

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

export default function Dashboard() {
  const { accounts, activeAccountId, setActiveAccount } = useAccountStore();
  const { trades } = useTradeStore();
  const { payouts } = usePayoutStore();
  const t = useTranslations("Dashboard");
  const tStats = useTranslations("Stats");
  const tradingDay = useTradingDay();
  const fmt = useFormat();
  const locale = useLocale();

  const activeAccounts = useMemo(() => getActiveAccounts(accounts), [accounts]);
  const switcherAccounts = activeAccounts.length > 0 ? activeAccounts : accounts;
  const activeAccount = accounts.find((a) => a.id === activeAccountId);
  const [viewUnit, setViewUnit] = useState<'USD' | 'R'>('USD');
  const [isPayoutsOpen, setIsPayoutsOpen] = useState(false);
  const [isAccountMenuOpen, setIsAccountMenuOpen] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (activeAccount && isAccountArchived(activeAccount) && activeAccounts.length > 0) {
      setActiveAccount(activeAccounts[0].id);
    }
  }, [activeAccount, activeAccounts, setActiveAccount]);

  useEffect(() => {
    if (!isAccountMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setIsAccountMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsAccountMenuOpen(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isAccountMenuOpen]);

  if (!activeAccount) {
    return (
      <div className="flex h-full items-center justify-center">
        <motion.div
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          className="text-center py-20 bg-gray-900/50 backdrop-blur-md p-10 rounded-3xl border border-gray-800 shadow-2xl"
        >
          <Activity className="w-12 h-12 text-green-500 mx-auto mb-4 opacity-50" />
          <h2 className="text-2xl font-bold text-white mb-2">{t('welcome')}</h2>
          <p className="text-gray-400 max-w-sm mx-auto">{t('no_account_desc')}</p>
        </motion.div>
      </div>
    );
  }

  const accountTrades = trades.filter((tr) => tr.accountId === activeAccountId);
  const accountPayouts = payouts.filter((p) => p.accountId === activeAccountId);

  const totalPnL = accountTrades.reduce((acc, trade) => acc + trade.pnl, 0);
  const totalPayouts = accountPayouts.reduce((acc, p) => acc + p.amount, 0);
  const riskDetails = calculateAccount1RRisk(activeAccount);
  const oneR = riskDetails.riskDollar;
  const riskTz = tradingDay.tz;
  const propRisk = riskTz
    ? computePropRiskSnapshot(accountTrades, activeAccount, { tz: riskTz, payouts: accountPayouts })
    : null;
  // The snapshot knows a matched broker balance; the plain sum only covers the moment before preferences load.
  const currentBalance = propRisk?.currentBalance ?? activeAccount.initialBalance + totalPnL - totalPayouts;
  // Target progress and growth follow that balance, so they agree with the Balance card.
  // Without a snapshot this equals totalPnL.
  const balancePnL = currentBalance - activeAccount.initialBalance + totalPayouts;
  const targetProgress = computeTargetProgress(activeAccount, balancePnL, totalPayouts, oneR);
  const isPersonalAccount = targetProgress.isPersonal;
  const capitalGrowthPercent = activeAccount.initialBalance > 0
    ? ((balancePnL / activeAccount.initialBalance) * 100)
    : 0;

  // R-Multiple (P3): only rated trades (risk set) count; one formula from @/lib/risk + @/lib/stats.
  const ratedTrades = accountTrades.filter(isRatedForR);
  const totalR = ratedTrades.reduce((acc, trade) => {
    const r = rMultiple(trade.pnl, trade.riskAmount);
    return r === null ? acc : acc + r;
  }, 0);
  const avgWinRValue = avgR(ratedTrades.filter(tr => tr.pnl > 0));
  const avgLossRValue = avgR(ratedTrades.filter(tr => tr.pnl < 0));
  // F-5: no rated sample -> "—" (never a fabricated 0.00R / 1.00R).
  const avgWinR = formatAvgR(avgWinRValue, "win");
  const avgLossR = formatAvgR(avgLossRValue, "loss");

  // Win Rate (P3): break-even excluded; integer display as before.
  const winRate = Math.round(computeWinRate(accountTrades));
  const winTradesCount = accountTrades.filter(tr => tr.pnl > 0).length;
  const totalTradesCount = winTradesCount + accountTrades.filter(tr => tr.pnl < 0).length;

  // Prop risk (P3): HWM / trailing drawdown / live bullets / consistency from @/lib/propRisk,
  // keyed by the user-tz trading day. Not computed before preferences have loaded.
  const maxDrawdownLimit = activeAccount.rules.trailingMaxDrawdown;
  const consistency = riskTz
    ? computeConsistency(accountTrades, activeAccount, riskTz, undefined, accountPayouts)
    : null;
  const consistencyGuidance = riskTz && consistency
    ? computeConsistencyGuidance(consistency, accountTrades, riskTz, accountResetOverride(activeAccount))
    : null;

  const modeLabelOf = (mode: ReturnType<typeof resolveDrawdownMode>) =>
    mode === "Static"
      ? t("mode_static")
      : mode === "End of Day"
        ? t("mode_eod")
        : t("mode_intraday");

  const drawdownMode = propRisk ? propRisk.drawdownMode : resolveDrawdownMode(activeAccount);
  const drawdownModeLabel = modeLabelOf(drawdownMode);
  // Vest and intraday trailing limits count open P&L; the app only knows closed trades.
  const ignoresOpenTrades =
    drawdownMode === "Intraday" ||
    (drawdownMode === "Static" && /\bvest\b/i.test(`${activeAccount.name} ${activeAccount.type}`));
  // A fresh broker match already includes open P&L up to its date; later trades bring the caveat back.
  const brokerMatch = resolveBrokerMatch(activeAccount);
  const brokerMatchDate = brokerMatch
    ? new Intl.DateTimeFormat(locale === "vi" ? "vi-VN" : "en-GB", {
        day: "numeric",
        month: locale === "vi" ? "numeric" : "short",
        timeZone: riskTz ?? undefined,
      }).format(new Date(brokerMatch.at))
    : null;
  const showOpenNote =
    ignoresOpenTrades &&
    (!brokerMatch || accountTrades.some((tr) => new Date(tr.date).getTime() > new Date(brokerMatch.at).getTime()));
  const isTrailingLocked = propRisk ? propRisk.isTrailingLocked : false;
  const highWaterMark = propRisk ? propRisk.highWaterMark : 0;
  const currentDrawdown = propRisk ? propRisk.currentDrawdown : 0;
  const breachLevel = propRisk ? propRisk.breachLevel : 0;
  const bufferRemaining = propRisk ? propRisk.bufferRemaining : 0;
  const liveBulletsRemaining = propRisk ? propRisk.liveBullets : 0;
  const drawdownPercentage = propRisk ? propRisk.drawdownPercentage : 0;
  const hasConsistencyRule = consistency ? consistency.hasRule : false;
  const consistencyLimit = consistency ? consistency.limit : 0;
  const currentConsistency = consistency ? consistency.currentConsistency : 0;
  const maxDailyProfit = consistency ? consistency.maxDailyProfit : 0;
  const maxDailyProfitDate = consistency ? consistency.maxDailyProfitDate : "";
  const isConsistencyViolated = consistency ? consistency.isViolated : false;
  const consistencySincePayout = Boolean(consistency?.sincePayoutDate);

  const safetyBadgeLabel =
    riskDetails.safetyLevel === "safe"
      ? t("safety_safe")
      : riskDetails.safetyLevel === "moderate"
        ? t("safety_moderate")
        : t("safety_danger");

  const currentDrawdownText =
    viewUnit === "R" && oneR > 0
      ? fmt.r(currentDrawdown / oneR)
      : fmt.money(currentDrawdown, { decimals: 0 });

  const bufferRemainingText =
    viewUnit === "R" && oneR > 0
      ? fmt.r(bufferRemaining / oneR)
      : fmt.money(bufferRemaining, { decimals: 0 });

  return (
    <div className="space-y-8 max-w-7xl mx-auto pb-10">
      <TradesLoadBanner />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <motion.div initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }}>
          <h2 className="text-3xl font-bold tracking-tight text-white">
            {t('welcome')}
          </h2>
          <p className="mt-1 text-sm text-gray-400">
            {t('here_is_overview')}
          </p>
        </motion.div>

        <div className="relative sm:static flex flex-wrap items-center gap-3">
          {/* Unit Toggle: USD vs R */}
          <div className="flex items-center gap-1 bg-gray-900/80 backdrop-blur-md p-1 rounded-xl border border-white/10 shadow-lg">
            <button
              type="button"
              onClick={() => setViewUnit('USD')}
              data-testid="unit-toggle-usd"
              className={clsx(
                "px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer",
                viewUnit === 'USD'
                  ? "bg-white/10 text-white shadow-sm"
                  : "text-gray-400 hover:text-gray-200"
              )}
            >
              $ USD
            </button>
            <button
              type="button"
              onClick={() => setViewUnit('R')}
              data-testid="unit-toggle-r"
              className={clsx(
                "px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1 cursor-pointer",
                viewUnit === 'R'
                  ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 shadow-sm"
                  : "text-gray-400 hover:text-gray-200"
              )}
            >
              {t('unit_r_multiple')}
            </button>
          </div>

          {/* Account Switcher Dropdown */}
          <div ref={accountMenuRef} className="sm:relative">
            <button
              type="button"
              onClick={() => setIsAccountMenuOpen((open) => !open)}
              aria-haspopup="listbox"
              aria-expanded={isAccountMenuOpen}
              aria-label={t("switch_account")}
              data-testid="account-switcher-trigger"
              className="inline-flex items-center gap-2 rounded-xl bg-gray-900/70 hover:bg-gray-900/90 backdrop-blur-md px-4 py-2 border border-white/10 hover:border-white/20 shadow-lg transition-colors cursor-pointer"
            >
              <span className="w-2 h-2 rounded-full bg-green-500 shadow-[0_0_8px_rgba(34,197,94,0.8)] shrink-0" />
              <span className="text-sm font-semibold text-white max-w-[180px] truncate">{activeAccount.name}</span>
              <ChevronDown
                className={clsx("w-4 h-4 text-gray-400 transition-transform", isAccountMenuOpen && "rotate-180")}
                aria-hidden="true"
              />
            </button>

            {isAccountMenuOpen && (
              <div
                role="listbox"
                aria-label={t("switch_account")}
                data-testid="account-switcher-menu"
                className="absolute left-0 sm:left-auto sm:right-0 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-2xl bg-gray-900/95 backdrop-blur-xl border border-white/10 shadow-2xl p-1.5 z-50 space-y-1"
              >
                {switcherAccounts.map((acc) => {
                  const isActive = acc.id === activeAccount.id;
                  const accMode = modeLabelOf(resolveDrawdownMode(acc));
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      data-testid={`account-option-${acc.id}`}
                      onClick={() => {
                        setActiveAccount(acc.id);
                        setIsAccountMenuOpen(false);
                      }}
                      className={clsx(
                        "w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-left transition-colors cursor-pointer",
                        isActive
                          ? "bg-emerald-500/15 border border-emerald-500/30 text-white"
                          : "hover:bg-white/5 border border-transparent text-gray-300"
                      )}
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold truncate">{acc.name}</div>
                        <div className="text-[11px] text-gray-400 truncate">
                          {acc.type} · {accMode}
                        </div>
                      </div>
                      {isActive && <Check className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      <AccountsRiskOverview />

      <WeeklyRule accountId={activeAccount.id} />

      <PayoutReadyCard account={activeAccount} onRecordPayout={() => setIsPayoutsOpen(true)} />

      {/* Priority Row 1: Session Survival — Today Risk Panel + Drawdown Guard + Consistency Rule */}
      <motion.div
        data-testid="risk-priority-section"
        variants={containerVariants}
        initial="hidden"
        animate="show"
        className={clsx("grid grid-cols-1 gap-6", hasConsistencyRule ? "lg:grid-cols-2" : "w-full")}
      >
        {/* Drawdown Monitor */}
        <motion.div
          data-testid="drawdown-card"
          variants={itemVariants}
          className={clsx(
            "relative overflow-hidden rounded-3xl border backdrop-blur-xl p-6 shadow-2xl transition-colors",
            drawdownPercentage > 80
              ? 'border-red-500/30 bg-red-950/20'
              : 'border-white/5 bg-gray-900/40 hover:bg-gray-900/60'
          )}
        >
          {/* Not gated on propRisk: today's risk shows for every account, even before preferences load. */}
          <TodayRiskPanel account={activeAccount} trades={accountTrades} viewUnit={viewUnit} />

          <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
            <div className="flex items-center gap-3">
              <div className={clsx("p-2 rounded-xl", drawdownPercentage > 80 ? 'bg-red-500/20' : 'bg-white/5')}>
                <ShieldAlert className={clsx("w-6 h-6", drawdownPercentage > 80 ? 'text-red-500' : 'text-gray-400')} />
              </div>
              <div>
                <h3 className="text-lg font-bold text-white">{isPersonalAccount ? t('personal_guard') : t('drawdown_guard')}</h3>
                <p className="text-sm text-gray-400">{t('limit')}: {fmt.money(maxDrawdownLimit, { decimals: 0 })}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {/* 1R & Safety Pill */}
              <span
                data-testid="one-r-safety-pill"
                className={clsx(
                  "inline-flex items-center gap-1.5 text-xs font-mono font-semibold px-2.5 py-1 rounded-full border",
                  riskDetails.safetyLevel === "safe"
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                    : riskDetails.safetyLevel === "moderate"
                      ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                      : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                )}
              >
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{t("one_r_label", { amount: fmt.money(oneR, { decimals: 0 }) })}</span>
                <span className="opacity-60">·</span>
                <span className="font-sans">{safetyBadgeLabel}</span>
              </span>
              <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                {drawdownModeLabel}
              </span>
              {drawdownMode === "Static" && (
                <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/30">
                  {t("fixed_from_initial")}
                </span>
              )}
              {isTrailingLocked && (
                <span
                  data-testid="trailing-locked-badge"
                  className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                >
                  <Lock className="w-3 h-3" />
                  {t("trailing_locked_badge")}
                </span>
              )}
            </div>
          </div>

          {!propRisk ? (
            <div className="flex items-center justify-center p-10" aria-busy="true">
              <Loader2 className="w-6 h-6 text-gray-500 animate-spin" />
            </div>
          ) : (
            <>
              <div className="flex items-baseline justify-between mb-3">
                <div>
                  <span data-testid="drawdown-current" className="text-4xl font-bold tracking-tight text-white font-mono">
                    {currentDrawdownText}
                  </span>
                  <span className="text-xs text-gray-400 ml-2">{t('current_drawdown')}</span>
                </div>
                <span className={clsx("font-bold text-lg", drawdownPercentage > 80 ? 'text-red-400' : 'text-green-400')}>
                  {drawdownPercentage.toFixed(1)}% <span className="text-sm font-normal opacity-70">{t('of_limit')}</span>
                </span>
              </div>

              <div className="w-full bg-gray-950/50 rounded-full h-3 overflow-hidden border border-white/10 shadow-inner mt-4 relative">
                <div className="absolute inset-0 bg-gradient-to-r from-gray-800 to-gray-700 opacity-30" />
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${Math.min(drawdownPercentage, 100)}%` }}
                  transition={{ duration: 1.5, ease: "easeOut", delay: 0.3 }}
                  className={clsx(
                    "h-full rounded-full relative shadow-[0_0_10px_currentColor]",
                    drawdownPercentage > 80
                      ? 'bg-gradient-to-r from-red-500 to-rose-400 text-red-500'
                      : drawdownPercentage > 50
                        ? 'bg-gradient-to-r from-yellow-500 to-amber-400 text-yellow-500'
                        : 'bg-gradient-to-r from-green-500 to-emerald-400 text-green-500'
                  )}
                >
                  <div className="absolute inset-0 bg-white/20 w-full h-full animate-pulse rounded-full"></div>
                </motion.div>
              </div>

              {/* HWM, Breach & Safety Buffer Grid */}
              <div className={clsx("grid gap-3 mt-4 pt-4 border-t border-white/5 text-xs", hasConsistencyRule ? "grid-cols-2" : "grid-cols-1 sm:grid-cols-3")}>
                <div className="bg-white/[0.02] p-2.5 rounded-xl border border-white/5">
                  <span className="text-gray-400 block text-[11px]">{t('peak_hwm')}</span>
                  <span className="font-bold text-white font-mono text-sm">{fmt.money(highWaterMark, { decimals: 0 })}</span>
                </div>
                <div className={clsx("bg-white/[0.02] p-2.5 rounded-xl border border-white/5", hasConsistencyRule ? "text-right" : "text-left")}>
                  <span className="text-gray-400 block text-[11px]">{t('breach_level')}</span>
                  <span className="font-bold text-rose-400 font-mono text-sm">{fmt.money(breachLevel, { decimals: 0 })}</span>
                </div>
                <div className={clsx("flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/20", hasConsistencyRule ? "col-span-2" : "col-span-1 sm:col-span-1")}>
                  <div className="flex items-center gap-2">
                    <span className="text-gray-300 text-xs font-medium">{t('safe_buffer')}</span>
                    <span
                      data-testid="drawdown-buffer"
                      className={clsx("font-bold font-mono text-sm", bufferRemaining < maxDrawdownLimit * 0.2 ? "text-rose-400" : "text-emerald-300")}
                    >
                      {bufferRemainingText}
                    </span>
                  </div>
                  {brokerMatchDate && (
                    <span data-testid="drawdown-match-note" className="order-last w-full text-[11px] text-gray-400">
                      {t('broker_match_note', { date: brokerMatchDate })}
                    </span>
                  )}
                  {showOpenNote && (
                    <span data-testid="drawdown-open-note" className="order-last w-full text-[11px] text-gray-400">
                      {t('open_trades_note')}
                    </span>
                  )}
                  <div className="flex items-center gap-1.5">
                    <span className={clsx(
                      "text-xs font-bold px-2.5 py-0.5 rounded-full border flex items-center gap-1",
                      liveBulletsRemaining >= 15 ? "bg-emerald-500/20 border-emerald-500/40 text-emerald-300" :
                      liveBulletsRemaining >= 8 ? "bg-amber-500/20 border-amber-500/40 text-amber-300" :
                      "bg-rose-500/20 border-rose-500/40 text-rose-300 animate-pulse"
                    )}>
                      {t('drawdown_bullets')} {t('bullets_left', { count: liveBulletsRemaining })}
                    </span>
                  </div>
                </div>
              </div>
            </>
          )}

          {drawdownPercentage > 80 && (
            <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="mt-4 p-3 bg-red-500/10 border border-red-500/20 rounded-xl flex gap-3">
              <AlertTriangle className="w-5 h-5 text-red-400 shrink-0" />
              <p className="text-sm text-red-400 font-medium leading-relaxed">{t('warning_drawdown')}</p>
            </motion.div>
          )}
        </motion.div>

        {/* Consistency Rule Monitor (Rendered only when account has consistency rule) */}
        {hasConsistencyRule && (
          <motion.div variants={itemVariants} className={clsx("relative overflow-hidden rounded-3xl border backdrop-blur-xl p-6 shadow-2xl transition-colors", isConsistencyViolated ? 'border-yellow-500/30 bg-yellow-950/20' : 'border-white/5 bg-gray-900/40 hover:bg-gray-900/60')}>
            <div className="flex items-center gap-3 mb-6">
              <div className={clsx("p-2 rounded-xl", isConsistencyViolated ? 'bg-yellow-500/20' : 'bg-white/5')}>
                <Target className={clsx("w-6 h-6", isConsistencyViolated ? 'text-yellow-500' : 'text-gray-400')} />
              </div>
              <div>
                <h3 className="text-lg font-bold text-white">{t('consistency_rule')}</h3>
                <p className="text-sm text-gray-400">
                  {t('limit')}: {consistencyLimit}% {t('max_single_day')}
                  {consistencySincePayout && (
                    <span className="ml-2 inline-flex items-center rounded-md bg-emerald-500/10 border border-emerald-500/30 px-1.5 py-0.5 text-xs font-medium text-emerald-300">
                      {t('consistency_since_payout')}
                    </span>
                  )}
                </p>
              </div>
            </div>

            {(consistencySincePayout ? currentConsistency <= 0 : totalPnL <= 0) ? (
              <div className="flex items-center justify-center h-24 border border-dashed border-white/10 rounded-xl bg-white/[0.02]">
                <p className="text-sm text-gray-500">{t('consistency_rule_applies')}</p>
              </div>
            ) : (
              <>
                <div className="flex items-baseline justify-between mb-3">
                  <span className="text-4xl font-bold tracking-tight text-white">
                    {currentConsistency.toFixed(1)}%
                  </span>
                  <div className="text-right">
                    <p className="text-sm text-gray-400 font-medium">{t('max_day')}: <span className="text-white">{fmt.money(maxDailyProfit, { decimals: 0 })}</span></p>
                    <p className="text-xs text-gray-500">{maxDailyProfitDate}</p>
                  </div>
                </div>

                <div className="w-full bg-gray-950/50 rounded-full h-3 overflow-hidden border border-white/10 shadow-inner mt-4 relative">
                  <div className="absolute inset-0 bg-gradient-to-r from-gray-800 to-gray-700 opacity-30" />
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${Math.min(currentConsistency, 100)}%` }}
                    transition={{ duration: 1.5, ease: "easeOut", delay: 0.4 }}
                    className={clsx("h-full rounded-full relative shadow-[0_0_10px_currentColor]", isConsistencyViolated ? 'bg-gradient-to-r from-yellow-500 to-amber-400 text-yellow-500' : 'bg-gradient-to-r from-blue-500 to-cyan-400 text-blue-500')}
                  >
                    <div className="absolute inset-0 bg-white/20 w-full h-full animate-pulse rounded-full"></div>
                  </motion.div>
                </div>

                {consistencyGuidance?.status === "safe" && consistencyGuidance.safeTodayHeadroom !== null && (
                  <div
                    data-testid="consistency-guidance"
                    className="mt-4 p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/20 text-xs font-medium text-cyan-200 leading-relaxed"
                  >
                    {t("consistency_safe_headroom", {
                      amount: fmt.money(Math.floor(consistencyGuidance.safeTodayHeadroom), { decimals: 0 }),
                      limit: consistencyLimit,
                    })}
                  </div>
                )}

                {isConsistencyViolated && (
                  <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="mt-4 p-3 bg-yellow-500/10 border border-yellow-500/20 rounded-xl flex gap-3">
                    <AlertTriangle className="w-5 h-5 text-yellow-500 shrink-0" />
                    <div className="space-y-1">
                      <p className="text-sm text-yellow-400 font-medium leading-relaxed">
                        {t('caution_consistency', { limit: consistencyLimit })}
                      </p>
                      {consistencyGuidance?.status === "violated" && consistencyGuidance.profitNeededToClear !== null && (
                        <p data-testid="consistency-guidance" className="text-xs font-semibold text-amber-200">
                          {t("consistency_needed_to_clear", {
                            amount: fmt.money(Math.ceil(consistencyGuidance.profitNeededToClear), { decimals: 0 }),
                            limit: consistencyLimit,
                          })}
                        </p>
                      )}
                    </div>
                  </motion.div>
                )}
              </>
            )}
          </motion.div>
        )}
      </motion.div>

      {/* Row 2: Account Overview — Balance, Win Rate, Profit Target / Funded Cushion / Personal Growth */}
      <motion.div
        data-testid="overview-metrics-section"
        variants={containerVariants}
        initial="hidden"
        animate="show"
        className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4"
      >
        {/* Balance Card */}
        <motion.div variants={itemVariants} className="relative overflow-hidden rounded-3xl border border-white/5 bg-gray-900/40 backdrop-blur-xl p-6 shadow-2xl group hover:bg-gray-900/60 transition-all hover:border-white/10 hover:shadow-[0_0_40px_rgba(59,130,246,0.1)]">
          <div className="absolute inset-0 bg-gradient-to-br from-blue-500/0 via-transparent to-transparent group-hover:from-blue-500/5 transition-colors duration-500 pointer-events-none" />
          <div className="absolute top-0 right-0 p-4 opacity-10 group-hover:opacity-20 group-hover:scale-110 transition-all duration-500">
            <Wallet className="w-16 h-16 text-blue-400" />
          </div>
          <div className="relative z-10">
            <dt className="truncate text-sm font-medium text-gray-400 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="p-1.5 bg-blue-500/20 rounded-lg"><Wallet className="w-4 h-4 text-blue-400" /></div>
                {viewUnit === 'USD' ? t('balance') : t('total_return_r')}
              </div>
              {viewUnit === 'R' && (
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                  {t('unit_r_multiple')}
                </span>
              )}
            </dt>
            <dd className="mt-4">
              {viewUnit === 'USD' ? (
                <>
                  <div className="text-4xl font-bold tracking-tight text-white font-mono">
                    {fmt.money(currentBalance, { decimals: 2 })}
                  </div>
                  <div className="mt-2 space-y-1">
                    {totalPnL !== 0 && (
                      <div className={clsx("flex items-center text-sm font-semibold", totalPnL > 0 ? 'text-green-400' : 'text-red-400')}>
                        {totalPnL > 0 ? <TrendingUp className="w-4 h-4 mr-1" /> : <TrendingDown className="w-4 h-4 mr-1" />}
                        <span className="font-mono">{fmt.money(totalPnL, { sign: "always", decimals: 2 })}</span>
                        <span className="ml-1.5 text-xs font-normal text-gray-400">{t('trading_pnl')}</span>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2 pt-1">
                      {totalPayouts > 0 ? (
                        <span className="text-xs text-emerald-300 font-mono">
                          {t('total_payouts')}: {fmt.money(totalPayouts, { decimals: 2 })}
                        </span>
                      ) : (
                        <span />
                      )}
                      <button
                        type="button"
                        onClick={() => setIsPayoutsOpen(true)}
                        data-testid="open-payouts-modal"
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20 transition-colors cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                        {t('record_payout')}
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className={clsx("text-4xl font-bold tracking-tight font-mono", totalR >= 0 ? "text-emerald-400" : "text-rose-400")}>
                    {totalR >= 0 ? `+${totalR.toFixed(2)}R` : `${totalR.toFixed(2)}R`}
                  </div>
                  <div className="mt-2 flex items-center justify-between text-xs text-gray-400 font-mono">
                    <span className="text-emerald-400">{t('avg_win_label', { value: avgWinR })}</span>
                    <span className="text-rose-400">{t('avg_loss_label', { value: avgLossR })}</span>
                  </div>
                </>
              )}
            </dd>
          </div>
        </motion.div>

        {/* Win Rate Card */}
        <motion.div variants={itemVariants} className="relative overflow-hidden rounded-3xl border border-white/5 bg-gray-900/40 backdrop-blur-xl p-6 shadow-2xl group hover:bg-gray-900/60 transition-all hover:border-white/10 hover:shadow-[0_0_40px_rgba(168,85,247,0.1)]">
          <div className="absolute inset-0 bg-gradient-to-br from-purple-500/0 via-transparent to-transparent group-hover:from-purple-500/5 transition-colors duration-500 pointer-events-none" />
          <div className="absolute top-0 right-0 p-4 opacity-10 group-hover:opacity-20 group-hover:scale-110 transition-all duration-500">
            <Percent className="w-16 h-16 text-purple-400" />
          </div>
          <div className="relative z-10">
            <dt className="truncate text-sm font-medium text-gray-400 flex items-center gap-2">
              <div className="p-1.5 bg-purple-500/20 rounded-lg"><Percent className="w-4 h-4 text-purple-400" /></div>
              {t('win_rate')}
            </dt>
            <dd className="mt-4 flex items-baseline gap-2">
              <span className="text-4xl font-bold tracking-tight text-white">{winRate}%</span>
              <span className="text-sm text-gray-500 font-medium">
                {t('win_loss_trades_count', { wins: winTradesCount, total: totalTradesCount })}
              </span>
            </dd>
            <p className="mt-1 text-[11px] text-gray-500">{tStats("winRateExcludesBE")}</p>
          </div>
        </motion.div>

        {/* Adaptive Card: Personal Capital Growth vs Prop Firm Profit Target / Funded Cushion */}
        {isPersonalAccount ? (
          <motion.div variants={itemVariants} className="relative overflow-hidden rounded-3xl border border-white/5 bg-gray-900/40 backdrop-blur-xl p-6 shadow-2xl group hover:bg-gray-900/60 transition-all sm:col-span-2 lg:col-span-2 hover:border-white/10 hover:shadow-[0_0_40px_rgba(16,185,129,0.1)]">
            <div className="absolute inset-0 bg-gradient-to-br from-emerald-500/0 via-transparent to-transparent group-hover:from-emerald-500/5 transition-colors duration-500 pointer-events-none" />
            <div className="absolute top-0 right-0 p-4 opacity-10 group-hover:opacity-20 group-hover:scale-110 transition-all duration-500">
              <TrendingUp className="w-24 h-24 text-emerald-400" />
            </div>
            <div className="relative z-10">
              <div className="flex justify-between items-start">
                <dt className="truncate text-sm font-medium text-gray-400 flex items-center gap-2">
                  <div className="p-1.5 bg-emerald-500/20 rounded-lg"><TrendingUp className="w-4 h-4 text-emerald-400" /></div>
                  {t('capital_growth')}
                </dt>
                <span className={clsx(
                  "text-xs font-semibold px-2.5 py-1 rounded-lg border",
                  capitalGrowthPercent >= 0
                    ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                    : "bg-rose-500/20 text-rose-300 border-rose-500/40"
                )}>
                  {t('net_roi')}: {capitalGrowthPercent >= 0 ? `+${capitalGrowthPercent.toFixed(2)}%` : `${capitalGrowthPercent.toFixed(2)}%`}
                </span>
              </div>

              <div className="mt-4 flex items-baseline gap-2">
                <span
                  data-testid="personal-growth-hero"
                  className={clsx("text-4xl font-bold tracking-tight font-mono", balancePnL >= 0 ? "text-emerald-400" : "text-rose-400")}
                >
                  {viewUnit === "R" ? fmt.r(totalR, { sign: "always" }) : fmt.money(balancePnL, { sign: "always" })}
                </span>
                <span className="text-sm text-gray-400">{t('personal_growth_desc')}</span>
              </div>

              <div className="mt-5 grid grid-cols-2 gap-3 pt-3 border-t border-white/5 text-xs">
                <div className="p-2.5 rounded-xl bg-white/[0.02] border border-white/5">
                  <span className="text-gray-400 block text-[11px]">{t('initial_deposit')}</span>
                  <span className="font-bold text-white font-mono text-sm">{fmt.money(activeAccount.initialBalance, { decimals: 0 })}</span>
                </div>
                <div className="p-2.5 rounded-xl bg-white/[0.02] border border-white/5">
                  <span className="text-gray-400 block text-[11px]">{t('balance')}</span>
                  <span className="font-bold text-white font-mono text-sm">{fmt.money(currentBalance, { decimals: 2 })}</span>
                </div>
              </div>
            </div>
          </motion.div>
        ) : (
          <motion.div variants={itemVariants} className="relative overflow-hidden rounded-3xl border border-white/5 bg-gray-900/40 backdrop-blur-xl p-6 shadow-2xl group hover:bg-gray-900/60 transition-all sm:col-span-2 lg:col-span-2 hover:border-white/10 hover:shadow-[0_0_40px_rgba(34,197,94,0.1)]">
            <div className="absolute inset-0 bg-gradient-to-br from-green-500/0 via-transparent to-transparent group-hover:from-green-500/5 transition-colors duration-500 pointer-events-none" />
            <div className="absolute top-0 right-0 p-4 opacity-10 group-hover:opacity-20 group-hover:scale-110 transition-all duration-500">
              <Target className="w-24 h-24 text-green-400" />
            </div>
            <div className="relative z-10">
              <div className="flex justify-between items-start gap-2">
                <dt className="truncate text-sm font-medium text-gray-400 flex items-center gap-2">
                  <div className="p-1.5 bg-green-500/20 rounded-lg"><Target className="w-4 h-4 text-green-400" /></div>
                  <span data-testid="target-card-title">
                    {targetProgress.isFunded ? t('funded_payout_target') : t('profit_target_progress')}
                  </span>
                </dt>
                <span className={clsx(
                  "text-xs font-semibold px-2.5 py-1 rounded-lg border shrink-0",
                  targetProgress.passed
                    ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40 shadow-[0_0_15px_rgba(16,185,129,0.2)]"
                    : "bg-white/5 text-gray-400 border-white/10"
                )}>
                  {targetProgress.passed
                    ? t('target_passed')
                    : `${t('target')}: ${targetProgress.profitTarget ? fmt.money(targetProgress.profitTarget, { decimals: 0 }) : EMPTY_VALUE}`}
                </span>
              </div>

              {targetProgress.profitTarget !== null ? (
                <>
                  <div className="mt-4 flex flex-wrap items-baseline justify-between gap-2">
                    <div className="flex items-baseline gap-2">
                      <span
                        data-testid="profit-target-hero"
                        className="text-4xl font-bold tracking-tight text-white font-mono"
                      >
                        {fmt.money(Math.max(0, balancePnL), { decimals: 0 })}
                      </span>
                      <span className="text-sm text-gray-400">{t('earned')}</span>
                    </div>
                    {!targetProgress.passed && targetProgress.remainingDollar !== null && (
                      <div
                        data-testid="target-remaining"
                        className="text-xs font-mono font-semibold px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/10 text-gray-200"
                      >
                        <span className="text-gray-400 font-sans mr-1">{t("target_remaining_label")}:</span>
                        {viewUnit === "R" && targetProgress.remainingR !== null ? (
                          <span>{fmt.r(targetProgress.remainingR, { decimals: 1 })}</span>
                        ) : (
                          <>
                            <span>{fmt.money(Math.round(targetProgress.remainingDollar), { decimals: 0 })}</span>
                            {targetProgress.remainingR !== null && (
                              <span className="text-gray-400 ml-1">
                                (~{fmt.r(targetProgress.remainingR, { decimals: 1 })})
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="mt-5 relative">
                    <div className="w-full bg-gray-950/50 rounded-full h-3 overflow-hidden border border-white/10 shadow-inner relative">
                      {/* Background Track */}
                      <div className="absolute inset-0 bg-gradient-to-r from-gray-800 to-gray-700 opacity-30" />
                      <motion.div
                        initial={{ width: 0 }}
                        animate={{ width: `${targetProgress.percent}%` }}
                        transition={{ duration: 1.5, ease: "easeOut", delay: 0.2 }}
                        className="bg-gradient-to-r from-green-500 to-emerald-400 h-full rounded-full relative shadow-[0_0_10px_rgba(52,211,153,0.5)]"
                      >
                        <div className="absolute inset-0 bg-white/20 w-full h-full animate-pulse rounded-full"></div>
                        <div className="absolute right-0 top-0 bottom-0 w-4 bg-white/30 rounded-full animate-ping opacity-50"></div>
                      </motion.div>
                    </div>
                    <div className="mt-2 flex justify-between text-xs font-medium">
                      <span>{fmt.money(0, { decimals: 0 })}</span>
                      {targetProgress.passed ? (
                        <span className="text-emerald-400 font-bold flex items-center gap-1">
                          {t('target_exceeded', { exceeded: fmt.money(targetProgress.surplus, { decimals: 0, withSymbol: false }) })}
                        </span>
                      ) : (
                        <span className="text-gray-500">
                          {targetProgress.percent.toFixed(1)}% {t('completed')}
                        </span>
                      )}
                    </div>
                  </div>
                </>
              ) : (
                <div className="mt-4">
                  <div className={clsx("text-4xl font-bold tracking-tight font-mono", targetProgress.netCushion >= 0 ? "text-emerald-400" : "text-rose-400")}>
                    {viewUnit === "R" && oneR > 0
                      ? fmt.r(targetProgress.netCushion / oneR, { sign: "always" })
                      : fmt.money(targetProgress.netCushion, { sign: "always", decimals: 0 })}
                  </div>
                  <p className="mt-1.5 text-sm text-gray-400">{t('funded_net_cushion')}</p>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </motion.div>

      <MarketSessionsBar />

      <DashboardRecentTrades
        trades={accountTrades}
        viewUnit={viewUnit}
      />

      <AccountPayoutsModal
        open={isPayoutsOpen}
        onClose={() => setIsPayoutsOpen(false)}
        account={activeAccount}
      />
    </div>
  );
}
