"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, Coffee, Flame, ShieldAlert } from "lucide-react";
import clsx from "clsx";
import { useTranslations } from "next-intl";
import type { Trade } from "@/store/useTradeStore";
import type { Account } from "@/store/useAccountStore";
import { useTradingDay } from "@/hooks/useTradingDay";
import { dailyProfitTargetStatus, evaluateHardStop, tradesOfTradingDay } from "@/lib/hardStop";
import { dailyLimitReached, dailyLossLeft } from "@/lib/accountsRisk";
import { accountResetOverride, computePropRiskSnapshot } from "@/lib/propRisk";
import { contractLimit } from "@/lib/firmTemplates";
import { usePayoutStore } from "@/store/usePayoutStore";
import { calculateAccount1RRisk, calculateRemainingBullets } from "@/lib/riskEngine";
import { pickEdgeNudge } from "@/lib/analyticsMath";
import { computeResetCountdown, isBulenoxAccount, minutesUntilBulenoxFlat } from "@/lib/dashboardMath";
import { isRatedForR, rMultiple } from "@/lib/risk";
import { EMPTY_VALUE } from "@/lib/format";
import { useFormat } from "@/lib/useFormat";

interface TodayRiskPanelProps {
  account: Account;
  trades: Trade[];
  viewUnit: "USD" | "R";
}

const TONES = {
  rose: { box: "bg-rose-500/15 border-rose-500/30", title: "text-rose-300", desc: "text-rose-200/80" },
  amber: { box: "bg-amber-500/15 border-amber-500/30", title: "text-amber-300", desc: "text-amber-200/80" },
  indigo: { box: "bg-indigo-500/15 border-indigo-500/30", title: "text-indigo-300", desc: "text-indigo-200/80" },
  plain: { box: "bg-white/5 border-white/10", title: "text-gray-200", desc: "text-gray-400" },
};

function Banner({ tone, icon: Icon, title, desc }: { tone: keyof typeof TONES; icon: typeof Flame; title: string; desc: string }) {
  const c = TONES[tone];
  return (
    <div role="alert" className={clsx("p-4 rounded-2xl border flex items-start gap-3", c.box)}>
      <Icon className={clsx("w-5 h-5 shrink-0 mt-0.5", c.title)} />
      <div>
        <h4 className={clsx("text-sm font-bold", c.title)}>{title}</h4>
        <p className={clsx("text-xs mt-1 leading-relaxed", c.desc)}>{desc}</p>
      </div>
    </div>
  );
}

/** Today's PnL, Hard Stop distance, daily-loss bullets, reset countdown and the discipline warnings. */
export function TodayRiskPanel({ account, trades, viewUnit }: TodayRiskPanelProps) {
  const t = useTranslations("Cockpit");
  const fmt = useFormat();
  const tradingDay = useTradingDay();
  const { payouts } = usePayoutStore();
  const [, setTick] = useState(0);

  // Refresh the reset countdown every minute while mounted.
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  const now = new Date();
  // Day-based output waits for preferences: no tz, no "today" trades.
  const resetOverride = accountResetOverride(account);
  const todayKey = tradingDay.ready ? tradingDay.key(now, resetOverride) : null;
  const countdown = tradingDay.ready && tradingDay.tz
    ? computeResetCountdown(tradingDay.tz, resetOverride, now)
    : null;
  const rawFlatMinutes = isBulenoxAccount(account) ? minutesUntilBulenoxFlat(now) : null;
  const bulenoxFlatMinutes =
    rawFlatMinutes !== null && rawFlatMinutes >= 0 && rawFlatMinutes <= 120 ? rawFlatMinutes : null;
  const todayTrades =
    todayKey && tradingDay.tz
      ? tradesOfTradingDay(trades, todayKey, tradingDay.tz, resetOverride).sort(
          (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
        )
      : null;

  const count = todayTrades?.length ?? 0;
  const wins = todayTrades?.filter((x) => x.pnl > 0).length ?? 0;
  const losses = todayTrades?.filter((x) => x.pnl < 0).length ?? 0;
  const pnl = todayTrades?.reduce((sum, x) => sum + x.pnl, 0) ?? 0;
  // Only rated trades contribute to R.
  const totalR =
    todayTrades?.reduce((sum, x) => sum + ((isRatedForR(x) ? rMultiple(x.pnl, x.riskAmount) : null) ?? 0), 0) ?? 0;

  // Same decision as the store guard. The warning shows even when enforcement is off.
  const hardStop = evaluateHardStop({ trades, account, tz: tradingDay.tz, prefsLoaded: tradingDay.ready, now });
  const limit = hardStop.limit ?? 0;
  const buffer = dailyLossLeft(hardStop);
  const oneR = calculateAccount1RRisk(account).riskDollar;
  const bullets = buffer !== null && oneR > 0 ? calculateRemainingBullets(buffer, oneR) : null;
  const breached = dailyLimitReached(hardStop);
  const usedPct = breached ? 100 : Math.min(hardStop.pct, 100);
  const warned = hardStop.state === "warn";
  const twoLosses = count >= 2 && todayTrades![0].pnl < 0 && todayTrades![1].pnl < 0;
  const maxTradesCap = hardStop.maxTradesPerDay;
  const capExceeded = Boolean(todayTrades && maxTradesCap !== null && hardStop.tradeCountExceeded);
  const highFreq = Boolean(todayTrades && maxTradesCap === null && count >= 5);

  const contracts =
    account.rules.scaling && tradingDay.tz
      ? contractLimit(
          account.rules.scaling,
          computePropRiskSnapshot(trades, account, { tz: tradingDay.tz, payouts }).currentBalance - account.initialBalance,
        )
      : null;

  const nudge =
    todayTrades && tradingDay.tz
      ? pickEdgeNudge(trades, { tz: tradingDay.tz, resetOverride, todayCount: count, now })
      : null;
  // R can average positive while dollars lose (uneven risk): then show dollars, not a "losing" +R.
  const nudgeAmount =
    nudge &&
    (nudge.avgR !== null && nudge.avgR < 0
      ? fmt.r(nudge.avgR)
      : fmt.money(Math.round(nudge.avgPnl), { decimals: 0 }));

  const shown = viewUnit === "R" ? totalR : pnl;
  const pnlText = !todayTrades
    ? EMPTY_VALUE
    : viewUnit === "R"
      ? `${totalR > 0 ? "+" : ""}${totalR.toFixed(2)}R`
      : fmt.money(Math.round(pnl), { decimals: 0, sign: "always" });

  const distanceText =
    buffer === null
      ? null
      : viewUnit === "R" && oneR > 0
        ? fmt.r(buffer / oneR)
        : fmt.money(Math.round(buffer), { decimals: 0 });

  const profitTarget = todayTrades ? dailyProfitTargetStatus(pnl, account.rules, account.initialBalance) : null;
  const targetPnlText = fmt.money(Math.round(pnl), { decimals: 0, sign: "always" });
  const targetAmountText = profitTarget ? fmt.money(Math.round(profitTarget.target), { decimals: 0, sign: "always" }) : "";

  return (
    <div data-testid="today-risk-panel" className="mb-6 pb-6 border-b border-white/5 space-y-4">
      {breached ? (
        <Banner
          tone="rose"
          icon={ShieldAlert}
          title={t("hard_stop_breached_title")}
          desc={t("hard_stop_breached_desc", { limit: fmt.money(limit, { decimals: 0, withSymbol: false }) })}
        />
      ) : (warned || (capExceeded && maxTradesCap !== null) || twoLosses || highFreq) ? (
        <div className="space-y-2.5">
          {warned && (
            <Banner
              tone="amber"
              icon={AlertTriangle}
              title={t("warning_loss_title", { percent: hardStop.pct.toFixed(0) })}
              desc={t("warning_loss_desc", {
                buffer: fmt.money(buffer ?? 0, { decimals: 0, withSymbol: false }),
                bullets: bullets ?? 0,
              })}
            />
          )}
          {capExceeded && maxTradesCap !== null && (
            <Banner
              tone="amber"
              icon={AlertTriangle}
              title={t("max_trades_reached_title", { count, max: maxTradesCap })}
              desc={t("max_trades_reached_desc", { max: maxTradesCap })}
            />
          )}
          {twoLosses && (
            <Banner
              tone="indigo"
              icon={Coffee}
              title={t("cool_down_title")}
              desc={t("cool_down_desc")}
            />
          )}
          {highFreq && (
            <Banner
              tone="plain"
              icon={Flame}
              title={t("high_freq_title", { count })}
              desc={t("high_freq_desc")}
            />
          )}
        </div>
      ) : null}

      {nudge && (
        <p data-testid="edge-nudge" className="text-xs text-amber-300/80">
          {nudge.kind === "number"
            ? t("edge_next_trade", { n: nudge.next, k: nudge.from, amount: nudgeAmount! })
            : t("edge_hour", { hour: nudge.hour, amount: nudgeAmount! })}
        </p>
      )}

      {contracts && (
        <p data-testid="contract-limit" className="text-xs text-gray-300">
          {t("contracts_today", { max: contracts.max, micro: contracts.max * 10 })}
          {contracts.next &&
            ` ${t("contracts_next", { need: fmt.money(contracts.next.need, { decimals: 0 }), max: contracts.next.max })}`}
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="p-4 rounded-2xl bg-white/[0.02] border border-white/5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-gray-400">{t("pnl_today")}</span>
              {countdown && (
                <span
                  data-testid="reset-countdown"
                  title={countdown.zone}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono text-gray-400 bg-white/[0.04] border border-white/10"
                >
                  <Clock className="w-3 h-3 text-gray-500" aria-hidden="true" />
                  {t("reset_countdown", {
                    hours: countdown.hours,
                    minutes: countdown.minutes,
                    time: countdown.resetLabel,
                  })}
                </span>
              )}
              {bulenoxFlatMinutes !== null && (
                <span
                  data-testid="bulenox-flat-countdown"
                  className={clsx(
                    "inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono border",
                    bulenoxFlatMinutes <= 30
                      ? "bg-amber-500/15 border-amber-500/40 text-amber-300 font-semibold"
                      : "bg-white/[0.04] border-white/10 text-gray-300",
                  )}
                >
                  <Clock className={clsx("w-3 h-3", bulenoxFlatMinutes <= 30 ? "text-amber-400" : "text-gray-400")} aria-hidden="true" />
                  {bulenoxFlatMinutes >= 60
                    ? t("bulenox_flat_hours", {
                        hours: Math.floor(bulenoxFlatMinutes / 60),
                        minutes: bulenoxFlatMinutes % 60,
                      })
                    : t("bulenox_flat_minutes", { minutes: bulenoxFlatMinutes })}
                </span>
              )}
            </div>
            {todayTrades && maxTradesCap !== null && (
              <span
                data-testid="today-trade-progress"
                className={clsx(
                  "px-2 py-0.5 rounded-md text-xs font-mono font-semibold border",
                  capExceeded
                    ? "bg-amber-500/15 border-amber-500/40 text-amber-300"
                    : "bg-white/5 border-white/10 text-gray-300"
                )}
              >
                {t("trades_progress", { count, max: maxTradesCap })}
              </span>
            )}
          </div>
          <div data-testid="today-pnl" className={clsx("my-2 text-3xl font-bold font-mono tracking-tight",
            shown > 0 ? "text-emerald-400" : shown < 0 ? "text-rose-400" : "text-gray-300")}>
            {pnlText}
          </div>
          {todayTrades && (
            <span className="text-xs text-gray-400">
              {count === 0 ? t("no_trades_today") : t("trades_win_loss", { wins, losses })}
            </span>
          )}
        </div>

        <div className="p-4 rounded-2xl bg-white/[0.02] border border-white/5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-gray-400">{t("hard_stop_dist")}</span>
            <span className={clsx("text-[10px] font-bold font-mono",
              !hardStop.configured ? "text-gray-500" : breached ? "text-rose-400" : warned ? "text-amber-400" : "text-emerald-400")}>
              {!hardStop.configured ? t("not_set") : breached ? t("limit_reached") : t("percent_used", { percent: hardStop.pct.toFixed(0) })}
            </span>
          </div>

          {buffer === null ? (
            <div className="my-2 text-sm text-gray-500">{t("no_daily_limit")}</div>
          ) : (
            <>
              <div data-testid="hard-stop-distance" className="mt-2 text-3xl font-bold font-mono text-white">
                {distanceText}
              </div>
              <div role="progressbar" aria-label={t("hard_stop_dist")} aria-valuemin={0} aria-valuemax={100}
                aria-valuenow={Math.round(usedPct)}
                className="w-full bg-gray-950/60 rounded-full h-1.5 overflow-hidden border border-white/5 mt-2">
                <div style={{ width: `${usedPct}%` }}
                  className={clsx("h-full transition-all duration-500", breached ? "bg-rose-500" : warned ? "bg-amber-500" : "bg-emerald-500")} />
              </div>
            </>
          )}

          {bullets !== null && (
            <div data-testid="daily-bullets" className="mt-2 flex items-center justify-between gap-2 text-xs text-gray-400">
              <span>{t("daily_bullets")}</span>
              <span className={clsx("font-bold font-mono",
                bullets >= 5 ? "text-emerald-400" : bullets >= 2 ? "text-amber-400" : "text-rose-400")}>{t("bullets_avail", { bullets })}</span>
            </div>
          )}
        </div>
      </div>

      {profitTarget && (
        profitTarget.reached ? (
          <div
            data-testid="daily-profit-target-strip"
            className="px-4 py-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 flex items-center gap-2 text-xs font-semibold text-emerald-300"
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
            <span>{t("daily_profit_target_reached", { target: targetAmountText })}</span>
          </div>
        ) : (
          <div
            data-testid="daily-profit-target-strip"
            className="px-4 py-2.5 rounded-lg border border-white/5 bg-white/[0.02] space-y-1.5"
          >
            <div className="flex items-center justify-between gap-2 text-xs text-gray-300 font-medium">
              <span>
                {t("daily_profit_target_progress", {
                  pnl: targetPnlText,
                  target: targetAmountText,
                  pct: profitTarget.pct,
                })}
              </span>
            </div>
            <div
              role="progressbar"
              aria-label={t("daily_profit_target_label")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={profitTarget.pct}
              data-testid="daily-profit-target-bar"
              className="w-full bg-gray-950/60 rounded-full h-1.5 overflow-hidden border border-white/5"
            >
              <div
                style={{ width: `${profitTarget.pct}%` }}
                className="h-full bg-emerald-500 transition-all duration-500"
              />
            </div>
          </div>
        )
      )}
    </div>
  );
}
