"use client";
import { useMemo } from "react";
import { useLocale } from "next-intl";
import {
  formatMoney, formatCompactMoney, formatNumber, formatPercent, formatPercentValue, formatR,
  formatDate, formatTime, formatDateTime, maskMoney, type FormatLocale,
} from "@/lib/format";
import { usePreferenceStore } from "@/store/usePreferenceStore";

type Instant = Date | string | number;

type MoneyOptions = Parameters<typeof formatMoney>[1] & { respectPrivacy?: boolean };
type CompactMoneyOptions = Parameters<typeof formatCompactMoney>[1] & { respectPrivacy?: boolean };

/**
 * Binds the active next-intl locale and user Privacy Mode preference.
 * When `privacyMode` is enabled, `money` and `compactMoney` return "••••" unless `{ respectPrivacy: false }`.
 */
export function useFormat() {
  const raw = useLocale();
  const locale: FormatLocale = raw === "vi" ? "vi" : "en";
  const privacyMode = usePreferenceStore((s) => Boolean(s.preferences?.privacyMode));
  return useMemo(() => ({
    privacyMode,
    money: (value: number | null | undefined, opts: MoneyOptions = {}) => {
      const { respectPrivacy = true, ...rest } = opts;
      return maskMoney(formatMoney(value, rest), respectPrivacy && privacyMode);
    },
    compactMoney: (value: number | null | undefined, opts: CompactMoneyOptions = {}) => {
      const { respectPrivacy = true, ...rest } = opts;
      return maskMoney(formatCompactMoney(value, rest), respectPrivacy && privacyMode);
    },
    number: formatNumber,
    percent: formatPercent,
    percentValue: formatPercentValue,
    r: formatR,
    date: (instant: Instant, timeZone: string) => formatDate(instant, { locale, timeZone }),
    time: (instant: Instant, timeZone: string) => formatTime(instant, { locale, timeZone }),
    dateTime: (instant: Instant, timeZone: string) => formatDateTime(instant, { locale, timeZone }),
  }), [locale, privacyMode]);
}
