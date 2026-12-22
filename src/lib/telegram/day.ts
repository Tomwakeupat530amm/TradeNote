/** The account's current trading day, with the same zone fallback as the Hard Stop. */
import { evaluateHardStop } from "@/lib/hardStop";
import { accountResetOverride } from "@/lib/propRisk";
import { fallbackTimeZone, isValidTimeZone } from "@/lib/tradingDay";
import type { Account } from "@/store/useAccountStore";

export { netPnlOfTradingDay, tradesOfTradingDay } from "@/lib/hardStop";

export function tradingDayOf(account: Account, tz: string | null, now: Date) {
  const zone = isValidTimeZone(tz) ? tz : fallbackTimeZone();
  const { dayKey } = evaluateHardStop({ trades: [], account, tz: zone, now });
  return { dayKey, zone, override: accountResetOverride(account) };
}
