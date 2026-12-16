"use client";

import { Suspense, lazy, useMemo, useState } from "react";
import { ArrowRight, BookOpen, Clock, FileSpreadsheet, PlusCircle } from "lucide-react";
import clsx from "clsx";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import type { Trade } from "@/store/useTradeStore";
import { useTradingDay } from "@/hooks/useTradingDay";
import { useHardStop } from "@/hooks/useHardStop";
import { useFormat } from "@/lib/useFormat";
import { getAssetBadgeStyle } from "@/lib/assetColors";
import { isRatedForR, rMultiple } from "@/lib/risk";
import { EMPTY_VALUE } from "@/lib/format";
import { TradeSlideOverDrawer } from "@/components/TradeSlideOverDrawer";

const LazyQuickLogTradeModal = lazy(() =>
  import("@/components/QuickLogTradeModal").then((m) => ({ default: m.QuickLogTradeModal })),
);

interface DashboardRecentTradesProps {
  accountId: string;
  trades: Trade[];
  viewUnit: "USD" | "R";
}

const MAX_RECENT = 5;

export function DashboardRecentTrades({ accountId, trades, viewUnit }: DashboardRecentTradesProps) {
  const locale = useLocale();
  const journalHref = `/${locale}/journal`;
  const t = useTranslations("Dashboard");
  const tJournal = useTranslations("Journal");
  const tHardStop = useTranslations("HardStop");
  const tradingDay = useTradingDay();
  const hardStop = useHardStop(accountId);
  const fmt = useFormat();

  const [editingTrade, setEditingTrade] = useState<Trade | null>(null);
  const [isQuickLogOpen, setIsQuickLogOpen] = useState(false);

  const recentTrades = useMemo(
    () =>
      [...trades]
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
        .slice(0, MAX_RECENT),
    [trades],
  );

  return (
    <section
      data-testid="dashboard-recent-trades"
      className="relative overflow-hidden rounded-3xl border border-white/5 bg-gray-900/40 backdrop-blur-xl p-6 shadow-2xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-xl bg-white/5">
            <Clock className="w-5 h-5 text-gray-300" aria-hidden="true" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-white">{t("recent_trades")}</h3>
            <p className="text-xs text-gray-400">{t("recent_trades_subtitle")}</p>
          </div>
        </div>

        <Link
          href={journalHref}
          data-testid="recent-trades-view-all"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold text-gray-300 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 transition-colors"
        >
          <span>{t("view_all")}</span>
          <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
        </Link>
      </div>

      {recentTrades.length === 0 ? (
        <div
          data-testid="recent-trades-empty"
          className="flex flex-col items-center justify-center text-center py-10 px-4 rounded-2xl border border-dashed border-white/10 bg-white/[0.02]"
        >
          <BookOpen className="w-9 h-9 text-gray-500 mb-3" aria-hidden="true" />
          <p className="text-sm font-semibold text-gray-200">{t("no_recent_trades")}</p>
          <p className="text-xs text-gray-400 mt-1 max-w-sm">{t("start_logging")}</p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => setIsQuickLogOpen(true)}
              disabled={hardStop.locked}
              title={hardStop.locked ? tHardStop("lockedSubmit") : undefined}
              data-testid="empty-log-first-trade"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold text-emerald-300 hover:text-white bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <PlusCircle className="w-4 h-4 text-emerald-400" aria-hidden="true" />
              <span>{t("log_first_trade_cta")}</span>
            </button>
            <Link
              href={journalHref}
              data-testid="empty-open-journal"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold text-gray-300 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 transition-colors"
            >
              <FileSpreadsheet className="w-4 h-4 text-gray-400" aria-hidden="true" />
              <span>{t("import_csv_journal")}</span>
            </Link>
          </div>
        </div>
      ) : (
        <div data-testid="recent-trades-list" className="divide-y divide-white/5">
          {recentTrades.map((trade) => {
            const badge = getAssetBadgeStyle(trade.asset);
            const rVal = isRatedForR(trade) ? rMultiple(trade.pnl, trade.riskAmount) : null;
            const pnlText = fmt.money(trade.pnl, { sign: "always" });
            const rText = rVal !== null ? fmt.r(rVal, { sign: "always" }) : null;
            const timeText = tradingDay.tz ? fmt.dateTime(trade.date, tradingDay.tz) : EMPTY_VALUE;
            const pnlTone =
              trade.pnl > 0 ? "text-emerald-400" : trade.pnl < 0 ? "text-rose-400" : "text-gray-300";

            return (
              <button
                key={trade.id}
                type="button"
                onClick={() => setEditingTrade(trade)}
                aria-label={t("edit_trade_aria", { asset: trade.asset || EMPTY_VALUE })}
                data-testid={`recent-trade-row-${trade.id}`}
                className="w-full py-3 px-3 -mx-3 first:pt-1 last:pb-1 rounded-xl hover:bg-white/[0.03] transition-colors flex items-center justify-between gap-4 text-left cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span
                    className={clsx(
                      "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold font-mono border shrink-0",
                      badge.bg,
                      badge.text,
                      badge.border,
                    )}
                  >
                    <span className={clsx("w-1.5 h-1.5 rounded-full", badge.dot)} />
                    {trade.asset || EMPTY_VALUE}
                  </span>

                  {trade.side && (
                    <span
                      data-testid={`recent-trade-side-${trade.id}`}
                      className={clsx(
                        "px-2 py-0.5 rounded-md text-[11px] font-semibold border shrink-0",
                        trade.side === "Long"
                          ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                          : "bg-rose-500/15 text-rose-300 border-rose-500/30",
                      )}
                    >
                      {trade.side === "Long" ? tJournal("side_long") : tJournal("side_short")}
                    </span>
                  )}

                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs text-gray-400">
                      <span className="font-mono whitespace-nowrap">{timeText}</span>
                      <span className="opacity-40">·</span>
                      <span className="font-mono whitespace-nowrap">
                        {t("size_short", { size: fmt.number(trade.lotSize) })}
                      </span>
                    </div>
                    {trade.notes && trade.notes.trim() !== "" && (
                      <p className="text-xs text-gray-500 truncate mt-0.5 max-w-md">{trade.notes}</p>
                    )}
                  </div>
                </div>

                <div className="text-right shrink-0 font-mono">
                  {viewUnit === "R" && rText !== null ? (
                    <>
                      <div className={clsx("text-sm font-bold", pnlTone)}>{rText}</div>
                      <div className="text-[11px] text-gray-500">{pnlText}</div>
                    </>
                  ) : (
                    <>
                      <div className={clsx("text-sm font-bold", pnlTone)}>{pnlText}</div>
                      {rText !== null && <div className="text-[11px] text-gray-500">{rText}</div>}
                    </>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {editingTrade && (
        <TradeSlideOverDrawer
          isOpen={true}
          onClose={() => setEditingTrade(null)}
          onSaved={() => setEditingTrade(null)}
          tradeToEdit={editingTrade}
        />
      )}

      {isQuickLogOpen && (
        <Suspense fallback={null}>
          <LazyQuickLogTradeModal
            isOpen={true}
            onClose={() => setIsQuickLogOpen(false)}
          />
        </Suspense>
      )}
    </section>
  );
}
