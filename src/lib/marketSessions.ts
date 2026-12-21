/**
 * DST-safe global market session timeline calculator (pure Intl, zero dependencies).
 *
 * Each session is anchored in its REAL local IANA timezone so summer/winter DST shifts
 * (Australia/Sydney, Europe/London, America/New_York) automatically map onto the user's
 * display timezone throughout the year.
 */
import { isValidTimeZone } from "@/lib/tradingDay";

export type MarketSessionId = "sydney" | "tokyo" | "london" | "new_york";

export interface MarketSessionDefinition {
  id: MarketSessionId;
  timeZone: string;
  /** Local opening hour (0..23) */
  openHour: number;
  /** Local opening minute (0..59) */
  openMinute: number;
  /** Local closing hour (0..23) */
  closeHour: number;
  /** Local closing minute (0..59) */
  closeMinute: number;
}

export interface SessionSegment {
  /** Inclusive start minute in [0, 1440) of the display timezone day */
  startMinute: number;
  /** Exclusive end minute in (0, 1440] of the display timezone day */
  endMinute: number;
}

export interface MarketSessionTimelineItem {
  id: MarketSessionId;
  timeZone: string;
  isOpen: boolean;
  /** Segments on [0, 1440) in displayTz; wrap-around across midnight splits into 2 sorted segments */
  segments: SessionSegment[];
  /** Formatted "HH:mm" open time in displayTz */
  openLabel: string;
  /** Formatted "HH:mm" close time in displayTz */
  closeLabel: string;
}

export interface NextMarketSession {
  id: MarketSessionId;
  minutesUntilOpen: number;
}

export interface MarketSessionsTimeline {
  displayTz: string;
  /** Current minute of day [0, 1440) in displayTz */
  currentMinute: number;
  /** Formatted current time "HH:mm" in displayTz */
  currentTimeLabel: string;
  sessions: MarketSessionTimelineItem[];
  openSessionIds: MarketSessionId[];
  /** True when all 4 traditional sessions are closed (weekend market shutdown) */
  isWeekend: boolean;
  nextSession: NextMarketSession | null;
}

export const MARKET_SESSIONS: readonly MarketSessionDefinition[] = [
  { id: "sydney", timeZone: "Australia/Sydney", openHour: 7, openMinute: 0, closeHour: 16, closeMinute: 0 },
  { id: "tokyo", timeZone: "Asia/Tokyo", openHour: 9, openMinute: 0, closeHour: 18, closeMinute: 0 },
  { id: "london", timeZone: "Europe/London", openHour: 8, openMinute: 0, closeHour: 17, closeMinute: 0 },
  { id: "new_york", timeZone: "America/New_York", openHour: 8, openMinute: 0, closeHour: 17, closeMinute: 0 },
];

const MINUTES_PER_DAY = 1440;
const FALLBACK_TZ = "UTC";

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 0 = Sun, 1 = Mon, ..., 6 = Sat */
  weekday: number;
}

const partsFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getPartsFormatter(tz: string): Intl.DateTimeFormat {
  let cached = partsFormatterCache.get(tz);
  if (cached) return cached;
  cached = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  partsFormatterCache.set(tz, cached);
  return cached;
}

function getZonedParts(date: Date, tz: string): ZonedParts {
  const parts = getPartsFormatter(tz).formatToParts(date);
  const num = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const weekdayStr = parts.find((p) => p.type === "weekday")?.value ?? "Sun";
  return {
    year: num("year"),
    month: num("month"),
    day: num("day"),
    hour: num("hour") % 24,
    minute: num("minute"),
    second: num("second"),
    weekday: WEEKDAY_MAP[weekdayStr] ?? 0,
  };
}

/**
 * Converts a local wall-clock date/time in an IANA timezone to the exact UTC Date
 * using two-step offset convergence (DST-safe across spring-forward/fall-back transitions).
 */
function zonedWallClockToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  tz: string,
): Date {
  const targetAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);

  let candidateMs = targetAsUtcMs;
  for (let i = 0; i < 2; i++) {
    const p = getZonedParts(new Date(candidateMs), tz);
    const actualAsUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0, 0);
    const diffMs = targetAsUtcMs - actualAsUtcMs;
    if (diffMs === 0) break;
    candidateMs += diffMs;
  }

  return new Date(candidateMs);
}

function formatMinuteOfDay(minuteOfDay: number): string {
  const normalized = ((Math.round(minuteOfDay) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const h = Math.floor(normalized / 60);
  const m = normalized % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function isLocalWeekday(weekday: number): boolean {
  return weekday >= 1 && weekday <= 5;
}

/**
 * Finds the soonest future weekday opening instant strictly after `now` for a session.
 */
function findNextOpenInstant(session: MarketSessionDefinition, now: Date): Date | null {
  const localNow = getZonedParts(now, session.timeZone);
  const nowMs = now.getTime();

  for (let dayOffset = 0; dayOffset <= 4; dayOffset++) {
    const calendar = new Date(Date.UTC(localNow.year, localNow.month - 1, localNow.day + dayOffset));
    const y = calendar.getUTCFullYear();
    const m = calendar.getUTCMonth() + 1;
    const d = calendar.getUTCDate();
    const dow = calendar.getUTCDay();
    if (!isLocalWeekday(dow)) continue;

    const openUtc = zonedWallClockToUtc(y, m, d, session.openHour, session.openMinute, session.timeZone);
    if (openUtc.getTime() > nowMs) {
      return openUtc;
    }
  }
  return null;
}

/**
 * Computes the 24h market sessions timeline mapped onto [0, 1440) minutes in `displayTz`.
 */
export function computeMarketSessionsTimeline(
  now: Date,
  displayTz: string | null | undefined,
): MarketSessionsTimeline {
  const safeDisplayTz = isValidTimeZone(displayTz) ? displayTz : FALLBACK_TZ;
  const dispNow = getZonedParts(now, safeDisplayTz);
  const currentMinute = dispNow.hour * 60 + dispNow.minute;

  const sessions: MarketSessionTimelineItem[] = [];
  const openSessionIds: MarketSessionId[] = [];
  let nextSession: NextMarketSession | null = null;

  for (const def of MARKET_SESSIONS) {
    const localNow = getZonedParts(now, def.timeZone);
    const localOpenMin = def.openHour * 60 + def.openMinute;
    const localCloseMin = def.closeHour * 60 + def.closeMinute;
    const localNowMin = localNow.hour * 60 + localNow.minute;

    const isOpen =
      isLocalWeekday(localNow.weekday) &&
      localNowMin >= localOpenMin &&
      localNowMin < localCloseMin;

    if (isOpen) {
      openSessionIds.push(def.id);
    }

    // Map today's local open/close onto [0, 1440) in displayTz.
    const openUtc = zonedWallClockToUtc(
      localNow.year,
      localNow.month,
      localNow.day,
      def.openHour,
      def.openMinute,
      def.timeZone,
    );
    const closeUtc = zonedWallClockToUtc(
      localNow.year,
      localNow.month,
      localNow.day,
      def.closeHour,
      def.closeMinute,
      def.timeZone,
    );

    const openInDisplay = getZonedParts(openUtc, safeDisplayTz);
    const startMinute = openInDisplay.hour * 60 + openInDisplay.minute;
    const durationMinutes = Math.max(
      1,
      Math.round((closeUtc.getTime() - openUtc.getTime()) / 60_000),
    );
    const endRaw = startMinute + durationMinutes;

    const segments: SessionSegment[] =
      endRaw <= MINUTES_PER_DAY
        ? [{ startMinute, endMinute: endRaw }]
        : [
            { startMinute: 0, endMinute: endRaw - MINUTES_PER_DAY },
            { startMinute, endMinute: MINUTES_PER_DAY },
          ];

    sessions.push({
      id: def.id,
      timeZone: def.timeZone,
      isOpen,
      segments,
      openLabel: formatMinuteOfDay(startMinute),
      closeLabel: formatMinuteOfDay(endRaw % MINUTES_PER_DAY),
    });

    const nextOpenUtc = findNextOpenInstant(def, now);
    if (nextOpenUtc) {
      const minutesUntilOpen = Math.max(
        1,
        Math.ceil((nextOpenUtc.getTime() - now.getTime()) / 60_000),
      );
      if (!nextSession || minutesUntilOpen < nextSession.minutesUntilOpen) {
        nextSession = { id: def.id, minutesUntilOpen };
      }
    }
  }

  return {
    displayTz: safeDisplayTz,
    currentMinute,
    currentTimeLabel: formatMinuteOfDay(currentMinute),
    sessions,
    openSessionIds,
    isWeekend: openSessionIds.length === 0,
    nextSession,
  };
}
