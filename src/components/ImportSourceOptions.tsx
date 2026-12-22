"use client";

import React from "react";
import { useLocale, useTranslations } from "next-intl";
import { useFormat } from "@/lib/useFormat";
import { getBrowserTimeZone } from "@/lib/timezoneSuggestion";
import { isValidTimeZone } from "@/lib/tradingDay";
import type { CsvAdapterId } from "@/lib/csvImport";

const storageKey = (adapter: CsvAdapterId) => `csv_source_tz:${adapter}`;

/** Saved choice for this platform, else this computer's zone (MT5 files use server time: UTC as before). */
export function defaultSourceTimeZone(adapter: CsvAdapterId): string {
  try {
    const saved = window.localStorage.getItem(storageKey(adapter));
    if (isValidTimeZone(saved)) return saved;
  } catch {
    // storage unavailable
  }
  return adapter === "mt5" ? "UTC" : (getBrowserTimeZone() ?? "UTC");
}

export function saveSourceTimeZone(adapter: CsvAdapterId, zone: string): void {
  try {
    window.localStorage.setItem(storageKey(adapter), zone);
  } catch {
    // storage unavailable: the choice lasts until the modal closes
  }
}

interface Props {
  /** null when every time in the file already carries a zone. */
  time: { zone: string; sessionZone: string; sample: string; onZoneChange: (zone: string) => void } | null;
  /** null when the Bulenox fee table does not apply. */
  fees: { enabled: boolean; total: number; unknownSymbols: string[]; onToggle: (on: boolean) => void } | null;
}

export function ImportSourceOptions({ time, fees }: Props) {
  const t = useTranslations("CsvImport");
  const locale = useLocale();
  const fmt = useFormat();
  if (!time && !fees) return null;

  const zones = time ? Array.from(new Set([time.zone, "UTC", ...Intl.supportedValuesOf("timeZone")])) : [];

  return (
    <div className="rounded-lg border border-line bg-surface-2/40 p-3 space-y-2 text-xs">
      {time && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 font-medium text-ink">
            {t("source_tz_label")}
            <select
              data-testid="csv-source-tz"
              value={time.zone}
              onChange={(e) => time.onZoneChange(e.target.value)}
              className="rounded-md border border-line bg-surface-1 px-2 py-1.5 text-xs text-ink"
            >
              {zones.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </select>
          </label>
          <span className="text-ink-muted" data-testid="csv-source-tz-preview">
            {t("source_tz_first_trade", {
              time: new Intl.DateTimeFormat(locale, {
                timeZone: time.sessionZone,
                dateStyle: "short",
                timeStyle: "short",
              }).format(new Date(time.sample)),
              zone: time.sessionZone,
            })}
          </span>
        </div>
      )}
      {fees && (
        <div className="space-y-1">
          <label className="flex items-center gap-2 font-medium text-ink cursor-pointer">
            <input
              type="checkbox"
              data-testid="csv-bulenox-fees"
              checked={fees.enabled}
              onChange={(e) => fees.onToggle(e.target.checked)}
              className="h-4 w-4 rounded border-line accent-accent"
            />
            <span>
              {fees.enabled ? t("bulenox_fees_added", { amount: fmt.money(fees.total) }) : t("bulenox_fees_off")}
            </span>
          </label>
          {fees.enabled && fees.unknownSymbols.length > 0 && (
            <p className="text-amber-300">{t("bulenox_fees_unknown", { symbols: fees.unknownSymbols.join(", ") })}</p>
          )}
        </div>
      )}
    </div>
  );
}
