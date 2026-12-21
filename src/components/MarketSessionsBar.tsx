"use client";

import { useEffect, useMemo, useState } from "react";
import { Clock } from "lucide-react";
import clsx from "clsx";
import { useTranslations } from "next-intl";
import { useTradingDay } from "@/hooks/useTradingDay";
import { fallbackTimeZone } from "@/lib/tradingDay";
import {
  computeMarketSessionsTimeline,
  type MarketSessionId,
} from "@/lib/marketSessions";

const TICK_HOURS = [0, 6, 12, 18, 24] as const;
const MINUTES_PER_DAY = 1440;

const SESSION_ACCENT: Record<MarketSessionId, { active: string; inactive: string }> = {
  sydney: {
    active: "bg-sky-400/80 border-sky-300/60",
    inactive: "bg-sky-400/20 border-sky-400/20",
  },
  tokyo: {
    active: "bg-amber-400/80 border-amber-300/60",
    inactive: "bg-amber-400/20 border-amber-400/20",
  },
  london: {
    active: "bg-indigo-400/85 border-indigo-300/60",
    inactive: "bg-indigo-400/20 border-indigo-400/20",
  },
  new_york: {
    active: "bg-emerald-400/85 border-emerald-300/60",
    inactive: "bg-emerald-400/20 border-emerald-400/20",
  },
};

const SESSION_LABEL_KEY: Record<MarketSessionId, "sessions_sydney" | "sessions_tokyo" | "sessions_london" | "sessions_new_york"> = {
  sydney: "sessions_sydney",
  tokyo: "sessions_tokyo",
  london: "sessions_london",
  new_york: "sessions_new_york",
};

export function MarketSessionsBar() {
  const t = useTranslations("Dashboard");
  const tradingDay = useTradingDay();
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    const id = setInterval(() => {
      setNow(new Date());
    }, 60_000);
    return () => clearInterval(id);
  }, []);

  const displayTz = tradingDay.tz || fallbackTimeZone();
  const timeline = useMemo(
    () => computeMarketSessionsTimeline(now, displayTz),
    [now, displayTz],
  );

  const formatCountdown = (minutesTotal: number): string => {
    const hoursTotal = Math.floor(minutesTotal / 60);
    const remMinutes = minutesTotal % 60;
    if (hoursTotal >= 24) {
      const days = Math.floor(hoursTotal / 24);
      const remHours = hoursTotal % 24;
      return t("sessions_in_days_hours", { days, hours: remHours });
    }
    if (hoursTotal > 0 && remMinutes > 0) {
      return t("sessions_in_hours_minutes", { hours: hoursTotal, minutes: remMinutes });
    }
    if (hoursTotal > 0) {
      return t("sessions_in_hours", { hours: hoursTotal });
    }
    return t("sessions_in_minutes", { minutes: Math.max(1, remMinutes) });
  };

  const markerLeftPct = (timeline.currentMinute / MINUTES_PER_DAY) * 100;

  return (
    <section
      data-testid="market-sessions-bar"
      className="bg-gray-900/40 border border-white/5 rounded-2xl p-4 space-y-3"
    >
      {/* Top Row: Title, Open Now badges, Next countdown, Timezone */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-sm font-semibold text-white">
            <Clock className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
            <h3>{t("sessions_title")}</h3>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {timeline.isWeekend ? (
              <span
                data-testid="sessions-weekend-badge"
                className="px-2 py-0.5 rounded-full bg-white/5 border border-white/10 text-gray-400 font-medium"
              >
                {t("sessions_weekend_closed")}
              </span>
            ) : (
              <>
                <span className="text-gray-400">{t("sessions_open_now")}</span>
                {timeline.openSessionIds.map((id) => (
                  <span
                    key={id}
                    data-testid={`session-open-pill-${id}`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-semibold"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
                    {t(SESSION_LABEL_KEY[id])}
                  </span>
                ))}
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-gray-400">
          {timeline.nextSession && (
            <span data-testid="sessions-next-countdown" className="flex items-center gap-1">
              <span>{t("sessions_next")}</span>
              <span className="text-gray-200 font-semibold">
                {t(SESSION_LABEL_KEY[timeline.nextSession.id])}
              </span>
              <span className="font-mono text-gray-300">
                {formatCountdown(timeline.nextSession.minutesUntilOpen)}
              </span>
            </span>
          )}
          <span
            data-testid="sessions-tz-label"
            className="font-mono text-gray-400 bg-white/[0.04] border border-white/10 px-2 py-0.5 rounded-md"
          >
            {timeline.displayTz} · {timeline.currentTimeLabel}
          </span>
        </div>
      </div>

      {/* 0h - 24h Tick Header */}
      <div className="space-y-2">
        <div className="grid grid-cols-[120px_1fr] sm:grid-cols-[156px_1fr] items-center gap-3">
          <div />
          <div className="flex items-center justify-between text-xs font-mono text-gray-500 select-none">
            {TICK_HOURS.map((h) => (
              <span key={h}>{`${h}h`}</span>
            ))}
          </div>
        </div>

        {/* 4 Compact Horizontal Session Tracks */}
        <div className="space-y-2">
          {timeline.sessions.map((session) => {
            const accent = SESSION_ACCENT[session.id];
            return (
              <div
                key={session.id}
                data-testid={`session-row-${session.id}`}
                data-open={session.isOpen ? "true" : "false"}
                className="grid grid-cols-[120px_1fr] sm:grid-cols-[156px_1fr] items-center gap-3"
              >
                <div className="flex items-center justify-between gap-1.5 min-w-0">
                  <span className="flex items-center gap-1.5 text-xs font-medium truncate">
                    <span
                      className={clsx(
                        "w-1.5 h-1.5 rounded-full shrink-0",
                        session.isOpen ? "bg-emerald-400" : "bg-gray-600",
                      )}
                      aria-hidden="true"
                    />
                    <span className={session.isOpen ? "text-white font-semibold" : "text-gray-400"}>
                      {t(SESSION_LABEL_KEY[session.id])}
                    </span>
                  </span>
                  <span className="hidden sm:inline font-mono text-xs text-gray-500 shrink-0">
                    {`${session.openLabel}–${session.closeLabel}`}
                  </span>
                </div>

                <div className="relative h-2.5 rounded-full bg-white/[0.05] overflow-hidden">
                  {/* Subtle 6h vertical gridlines */}
                  <div className="absolute inset-y-0 left-1/4 w-px bg-white/[0.05]" aria-hidden="true" />
                  <div className="absolute inset-y-0 left-1/2 w-px bg-white/[0.05]" aria-hidden="true" />
                  <div className="absolute inset-y-0 left-3/4 w-px bg-white/[0.05]" aria-hidden="true" />

                  {session.segments.map((seg, idx) => {
                    const leftPct = (seg.startMinute / MINUTES_PER_DAY) * 100;
                    const widthPct = ((seg.endMinute - seg.startMinute) / MINUTES_PER_DAY) * 100;
                    return (
                      <div
                        key={idx}
                        data-testid={`session-segment-${session.id}-${idx}`}
                        className={clsx(
                          "absolute inset-y-0 rounded-full border",
                          session.isOpen ? accent.active : accent.inactive,
                        )}
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                      />
                    );
                  })}

                  {/* Crisp current-time vertical marker */}
                  <div
                    role="img"
                    aria-label={t("sessions_now_aria", { time: timeline.currentTimeLabel })}
                    data-testid={`session-now-marker-${session.id}`}
                    className="absolute inset-y-0 w-0.5 bg-white"
                    style={{ left: `${markerLeftPct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
