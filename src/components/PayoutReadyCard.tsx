"use client";

import { AlertTriangle, ArrowRight, Check, X } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useTradingDay } from "@/hooks/useTradingDay";
import {
  computePayoutStatus,
  formatShortCalendarDate,
  nextBulenoxPayoutDates,
  type PayoutCondition,
} from "@/lib/payoutRules";
import { resolveBrokerMatch } from "@/lib/propRisk";
import { useFormat } from "@/lib/useFormat";
import type { Account } from "@/store/useAccountStore";
import { usePayoutStore } from "@/store/usePayoutStore";
import { isHistoryReady, useTradeStore } from "@/store/useTradeStore";

/** "When can I withdraw, and what is missing" for a funded account with a known payout program. */
export function PayoutReadyCard({ account, onRecordPayout }: { account: Account; onRecordPayout?: () => void }) {
  const t = useTranslations("PayoutReady");
  const rawLocale = useLocale();
  const locale = rawLocale === "vi" ? "vi" : "en";
  const fmt = useFormat();
  const { tz } = useTradingDay();
  const { payouts, allPayoutsLoaded } = usePayoutStore();
  const trades = useTradeStore((s) => s.trades);
  const isLoading = useTradeStore((s) => s.isLoading);
  const loadError = useTradeStore((s) => s.loadError);
  const isFullyLoaded = useTradeStore((s) => s.isFullyLoaded);
  const loadedAccountId = useTradeStore((s) => s.loadedAccountId);
  // Partial history or unknown payouts would give a wrong "you can withdraw".
  if (!tz || !allPayoutsLoaded) return null;
  if (!isHistoryReady({ isLoading, loadError, isFullyLoaded, loadedAccountId }, account.id)) return null;
  const status = computePayoutStatus(account, trades, payouts, { tz });
  if (!status) return null;

  const money = (value: number) => fmt.money(value, { decimals: 0 });
  const matchedAt = status.historyIncomplete ? resolveBrokerMatch(account)?.at : undefined;
  const weeklyCycle =
    status.program === "bulenox_master" || status.program === "bulenox_momentum" ? nextBulenoxPayoutDates() : null;

  const missing: string[] = [];
  let missingProfit = 0;
  for (const c of status.conditions) {
    if (c.ok) continue;
    if (c.key !== "days") missingProfit = Math.max(missingProfit, c.missing);
    else if (c.dayMin === null) missing.push(t("missing_days", { count: c.missing }));
    else missing.push(t("missing_profit_days", { count: c.missing, amount: money(c.dayMin) }));
  }
  // New profit counts toward every dollar condition at once, so only the largest gap is listed.
  if (missingProfit > 0) missing.push(t("missing_profit", { amount: money(missingProfit) }));

  const label = (c: PayoutCondition) => {
    switch (c.key) {
      case "days":
        return c.dayMin === null
          ? t("days", { have: c.have, need: c.need })
          : t("profit_days", { amount: money(c.dayMin), have: c.have, need: c.need });
      case "goal":
        return t("goal", { have: money(c.have), need: money(c.need) });
      case "bestDay":
        return c.percent === null
          ? t("best_day_none", { limit: c.limit })
          : t("best_day", { percent: Math.ceil(c.percent * 10) / 10, limit: c.limit });
      case "minimum":
        return t("minimum", { amount: money(c.min) });
      default:
        return t("balance");
    }
  };

  const recordClass =
    "inline-flex items-center gap-1 rounded-control border border-line bg-surface-2 px-2 py-0.5 text-label font-medium text-accent hover:bg-surface-1";
  const recordLabel = (
    <>
      {t("record_payout")}
      <ArrowRight className="h-3 w-3 shrink-0" aria-hidden="true" />
    </>
  );

  return (
    <section data-testid="payout-ready" className="rounded-2xl border border-white/5 bg-white/[0.02] px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs text-gray-400">{t("title")}</h3>
        {status.eligible && !status.historyIncomplete &&
          (onRecordPayout ? (
            <button type="button" onClick={onRecordPayout} data-testid="payout-record-link" className={`${recordClass} cursor-pointer`}>
              {recordLabel}
            </button>
          ) : (
            <Link href={`/${locale}/accounts`} data-testid="payout-record-link" className={recordClass}>
              {recordLabel}
            </Link>
          ))}
      </div>
      <p className={`text-base font-semibold ${status.eligible ? "text-emerald-300" : "text-white"}`}>
        {status.historyIncomplete
          ? t("history_incomplete")
          : !status.eligible
          ? t("not_ready", { items: missing.join(", ") })
          : status.receive === null
            ? t("ready_no_split", { amount: money(status.available) })
            : t("ready", { amount: money(status.available), receive: money(status.receive) })}
      </p>
      {matchedAt && (
        <p className="text-xs text-gray-400">{t("history_incomplete_detail", { date: fmt.date(matchedAt, tz) })}</p>
      )}
      <ul className="mt-2 space-y-1 text-xs text-gray-400">
        {status.conditions.map((c) => {
          const Icon = c.ok ? Check : X;
          return (
            <li key={c.key} data-testid={`payout-row-${c.key}`} className="flex flex-wrap items-center gap-x-2">
              <Icon
                className={`w-3.5 h-3.5 shrink-0 ${c.ok ? "text-emerald-400" : "text-amber-300"}`}
                aria-label={t(c.ok ? "met" : "unmet")}
              />
              <span className="min-w-0 max-w-[calc(100%-1.375rem)] sm:max-w-none">{label(c)}</span>
              {!c.ok && c.missing > 0 && (
                <span className="text-amber-300">
                  {c.key === "days" ? t("short_days", { count: c.missing }) : t("short", { amount: money(c.missing) })}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {weeklyCycle && (
        <p data-testid="payout-schedule" className="mt-2 text-xs text-gray-400">
          {t("schedule", {
            cutoff: formatShortCalendarDate(weeklyCycle.cutoffDate, locale),
            payout: formatShortCalendarDate(weeklyCycle.payoutDate, locale),
          })}
        </p>
      )}
      {status.program === "vest_funded" && <p className="mt-2 text-xs text-gray-400">{t("open_positions")}</p>}
      {status.inactiveDays !== null && (
        <p data-testid="payout-inactive" className="mt-2 flex items-center gap-1 text-xs text-amber-300">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          {t("inactive", { count: status.inactiveDays })}
        </p>
      )}
    </section>
  );
}
