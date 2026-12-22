"use client";

import { AlertTriangle } from "lucide-react";
import { useTranslations } from "next-intl";
import { useAutoMistakes } from "@/hooks/useAutoMistakes";
import { useTradingDay } from "@/hooks/useTradingDay";
import { QUICK_REENTRY_MINUTES } from "@/lib/autoMistakes";
import { useFormat } from "@/lib/useFormat";
import { pickWeeklyRule } from "@/lib/weeklyRule";
import { useAccountStore } from "@/store/useAccountStore";
import { isHistoryReady, useTradeStore } from "@/store/useTradeStore";

/** This week's rule for one account; renders nothing until that account's full history is loaded. */
export function WeeklyRule({ accountId, compact = false }: { accountId: string | null | undefined; compact?: boolean }) {
  const t = useTranslations("WeeklyRule");
  const fmt = useFormat();
  const { tz } = useTradingDay();
  const detected = useAutoMistakes(accountId);
  const account = useAccountStore((s) => s.accounts).find((a) => a.id === accountId);
  const trades = useTradeStore((s) => s.trades);
  const isLoading = useTradeStore((s) => s.isLoading);
  const loadError = useTradeStore((s) => s.loadError);
  const isFullyLoaded = useTradeStore((s) => s.isFullyLoaded);
  const loadedAccountId = useTradeStore((s) => s.loadedAccountId);
  if (!isHistoryReady({ isLoading, loadError, isFullyLoaded, loadedAccountId }, accountId)) return null;
  if (!detected || !account || !tz) return null;
  const rule = pickWeeklyRule(trades, detected.byTrade, account, tz);
  if (!rule) return null;

  const text = t(`rule_${rule.kind}`, {
    max: Math.floor(Number(account.rules?.maxTradesPerDay)),
    minutes: QUICK_REENTRY_MINUTES,
  });
  const broken = rule.violations > 0 && (
    <span className="inline-flex items-center gap-1 text-amber-300">
      <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      {t(compact ? "broken_short" : "broken", { count: rule.violations })}
    </span>
  );

  if (compact) {
    return (
      <p data-testid="weekly-rule-compact" className="flex flex-wrap items-center gap-x-2 text-xs text-gray-400">
        <span>{t("label")}: {text}</span>
        {broken}
      </p>
    );
  }
  return (
    <div
      data-testid="weekly-rule"
      className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-2xl border border-white/5 bg-white/[0.02] px-4 py-3 text-xs text-gray-400"
    >
      <p className="text-sm text-gray-400">
        {t("label")}: <span className="font-semibold text-white">{text}</span>
      </p>
      <span>{t("cost", { amount: fmt.money(Math.round(rule.cost), { decimals: 0 }) })}</span>
      {broken || <span>{t("clean")}</span>}
    </div>
  );
}
