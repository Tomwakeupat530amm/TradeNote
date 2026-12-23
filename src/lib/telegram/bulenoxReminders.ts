/** Daily Bulenox reminders: the weekly-trade rule and the Friday payout cutoff. Pure. */
import { formatMoney } from "@/lib/format";
import { computePayoutStatus, INACTIVITY_WARN_DAYS, tradingDaysSince } from "@/lib/payoutRules";
import type { PropRiskPayout, PropRiskTrade } from "@/lib/propRisk";
import { tradingDayKey } from "@/lib/tradingDay";
import { tradingDayOf } from "@/lib/telegram/day";
import { botText, type BotLocale } from "@/lib/telegram/text";
import type { Account } from "@/store/useAccountStore";

export type ReminderAccount = Account & { createdAt?: string };

/** Kept in `telegram_links.alert_keys` next to the account ids; the value is the CT date last sent. */
export interface Reminder {
  key: "bulenox_inactive" | "bulenox_friday_payout";
  date: string;
  text: string;
}

export function isBulenoxMaster(account: Account): boolean {
  return (
    account.rules?.archived !== true &&
    account.type.endsWith(" - Funded") &&
    (account.rules?.payoutProgram?.startsWith("bulenox") ?? false)
  );
}

/** Fast Track pays Mon-Fri same day before 12:01 PM CT, not on the Friday 23:59 CT -> Wednesday cycle. */
export function hasFridayPayoutCutoff(account: Account): boolean {
  return isBulenoxMaster(account) && account.rules?.payoutProgram !== "bulenox_fast_track";
}

export function isFridayInChicago(now: Date): boolean {
  return new Date(tradingDayKey(now, "America/Chicago")).getUTCDay() === 5;
}

export function bulenoxReminders(input: {
  accounts: ReminderAccount[];
  trades: PropRiskTrade[];
  payouts: PropRiskPayout[];
  tz: string | null;
  now: Date;
  locale: BotLocale;
  sent: Record<string, unknown> | null;
}): Reminder[] {
  const { trades, payouts, tz, now, locale } = input;
  const date = tradingDayKey(now, "America/Chicago");
  const friday = isFridayInChicago(now);
  const idle: string[] = [];
  const ready: string[] = [];
  for (const account of input.accounts.filter(isBulenoxMaster)) {
    const { zone, override } = tradingDayOf(account, tz, now);
    const own = trades.filter((t) => t.accountId === account.id);
    // No trade ever: count from the account's creation; unknown creation date stays silent.
    const last = own.length > 0 ? Math.max(...own.map((t) => Date.parse(t.date))) : Date.parse(account.createdAt ?? "");
    if (Number.isFinite(last)) {
      const days = tradingDaysSince(new Date(last), zone, override, now);
      if (days >= INACTIVITY_WARN_DAYS) idle.push(botText(locale, "bulenox_inactive_line", { account: account.name, days }));
    }
    if (!friday || !hasFridayPayoutCutoff(account)) continue;
    const status = computePayoutStatus(account, own, payouts, { tz: zone, now });
    if (!status?.eligible || status.available <= 0) continue;
    ready.push(
      botText(locale, "bulenox_payout_line", {
        account: account.name,
        gross: formatMoney(status.available),
        net: formatMoney(status.receive ?? 0),
      }),
    );
  }
  const out: Reminder[] = [];
  const add = (key: Reminder["key"], text: "bulenox_inactive" | "bulenox_payout", lines: string[]) => {
    if (lines.length > 0 && input.sent?.[key] !== date) out.push({ key, date, text: botText(locale, text, { lines: lines.join("\n") }) });
  };
  add("bulenox_inactive", "bulenox_inactive", idle);
  add("bulenox_friday_payout", "bulenox_payout", ready);
  return out;
}
