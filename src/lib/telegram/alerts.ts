/** Alerts: each at most once per account per trading day and kind; the streak once per streak. */
import { dailyProfitTargetStatus, evaluateHardStop } from "@/lib/hardStop";
import { formatMoney } from "@/lib/format";
import { accountTrades, check, userTimeZone, type BotTrade, type Link } from "@/lib/telegram/data";
import { tradesOfTradingDay, tradingDayOf } from "@/lib/telegram/day";
import { adminDb, sendMessage } from "@/lib/telegram/server";
import { botText, toBotLocale } from "@/lib/telegram/text";
import type { Account } from "@/store/useAccountStore";

export interface AlertState {
  day: string;
  warn?: boolean;
  limit?: boolean;
  /** id of the last non-losing trade before the alerted streak ("start" = none). */
  streak?: string;
  maxTrades?: boolean;
  dailyTarget?: boolean;
}

export type AlertKind = "warn" | "limit" | "streak" | "max_trades" | "daily_target";

export function pickAlerts(
  today: BotTrade[],
  state: "ok" | "warn" | "breach",
  previous: AlertState,
  tradeCountExceeded: boolean = false,
  dailyTargetReached: boolean = false,
) {
  const next: AlertState = { ...previous };
  const kinds: AlertKind[] = [];
  if (state === "breach" && !next.limit) {
    kinds.push("limit");
    next.limit = next.warn = true;
  } else if (state === "warn" && !next.warn) {
    kinds.push("warn");
    next.warn = true;
  }
  let start = today.length;
  while (start > 0 && today[start - 1].pnl < 0) start--;
  const count = today.length - start;
  const anchor = start > 0 ? today[start - 1].id : "start";
  if (count >= 2 && next.streak !== anchor) {
    kinds.push("streak");
    next.streak = anchor;
  }
  if (tradeCountExceeded && !next.maxTrades) {
    kinds.push("max_trades");
    next.maxTrades = true;
  }
  if (dailyTargetReached && !next.dailyTarget) {
    kinds.push("daily_target");
    next.dailyTarget = true;
  }
  return { kinds, next, count };
}

// shortcut: read-modify-write of alert_keys, two saves in the same instant can alert twice;
// use a compare-and-swap update if that is ever seen.
export async function sendAlerts(link: Link, account: Account, now: Date = new Date()): Promise<void> {
  const [trades, tz] = await Promise.all([accountTrades(link.user_id, account.id), userTimeZone(link.user_id)]);
  const { dayKey, zone, override } = tradingDayOf(account, tz, now);
  const evaluation = evaluateHardStop({ trades, account, tz: zone, now });
  const stored = link.alert_keys?.[account.id] as AlertState | undefined;
  const today = tradesOfTradingDay(trades, dayKey, zone, override);
  const todayPnl = today.reduce((sum, t) => sum + t.pnl, 0);
  const targetStatus = dailyProfitTargetStatus(todayPnl, account.rules, account.initialBalance);
  const { kinds, next, count } = pickAlerts(
    today,
    evaluation.state,
    stored?.day === dayKey ? stored : { day: dayKey },
    evaluation.tradeCountExceeded,
    targetStatus?.reached ?? false,
  );
  if (kinds.length === 0) return;

  const locale = toBotLocale(link.locale);
  const left = Math.max(0, (evaluation.limit ?? 0) - evaluation.lossToday);
  const values = {
    account: account.name,
    pct: Math.floor(evaluation.pct),
    left: formatMoney(left),
    count,
    trades: evaluation.tradesTodayCount,
    max: evaluation.maxTradesPerDay ?? 0,
    pnl: formatMoney(todayPnl, { sign: "always" }),
    target: formatMoney(targetStatus?.target ?? 0, { sign: "always" }),
  };
  const key = {
    warn: "alert_warn",
    limit: "alert_limit",
    streak: "alert_streak",
    max_trades: "alert_max_trades",
    daily_target: "alert_daily_target",
  } as const;
  await sendMessage(link.chat_id, kinds.map((k) => botText(locale, key[k], values)).join("\n"));

  // Recorded only after a successful send, so a failed one is retried after the next trade.
  const alert_keys = { ...link.alert_keys, [account.id]: next };
  check(await adminDb().from("telegram_links").update({ alert_keys }).eq("user_id", link.user_id));
  link.alert_keys = alert_keys;
}
