/**
 * Trading-day keys (hardening P3, B3). Pure, Intl-only, no dependencies.
 *
 * Convention: the key is a local calendar date (YYYY-MM-DD) naming the trading session. The session
 * starts on localDate when localTime >= resetTime, otherwise on the previous date. A reset before
 * 12:00 names it by that START date; a reset at 12:00 or later by the date it ENDS (the broker's
 * trade date). Without an override the reset is 00:00 in the user's timezone. Wall-clock time is
 * read in the zone, so DST is handled.
 */

export interface ResetOverride {
  /** "HH:mm" 24h; blank/invalid = 00:00 */
  resetTime?: string | null;
  /** IANA zone; blank = the user's timezone */
  resetTz?: string | null;
}

export type Instant = Date | string | number;

const FALLBACK_TZ = "UTC";
const formatterCache = new Map<string, Intl.DateTimeFormat>();
const invalidZones = new Set<string>();
const warnedZones = new Set<string>();

function getFormatter(tz: string): Intl.DateTimeFormat | null {
  const cached = formatterCache.get(tz);
  if (cached) return cached;
  if (invalidZones.has(tz)) return null;
  try {
    const f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    formatterCache.set(tz, f);
    return f;
  } catch (err) {
    if (err instanceof RangeError) {
      invalidZones.add(tz);
      return null;
    }
    throw err;
  }
}

export function isValidTimeZone(tz: string | null | undefined): tz is string {
  return typeof tz === "string" && tz.trim() !== "" && getFormatter(tz) !== null;
}

/** Returns a usable zone; invalid -> UTC with a one-time console warning. */
function safeZone(tz: string | null | undefined): string {
  if (isValidTimeZone(tz)) return tz;
  const label = String(tz);
  if (!warnedZones.has(label)) {
    warnedZones.add(label);
    console.warn(`[tradingDay] invalid timezone "${label}", falling back to ${FALLBACK_TZ}`);
  }
  return FALLBACK_TZ;
}

/**
 * Zone resolution: the override tz when valid, else the user tz when valid, else UTC.
 * An invalid override must never skip the user's own zone.
 */
export function resolveZone(overrideTz: string | null | undefined, userTz: string | null | undefined): string {
  if (typeof overrideTz === "string" && overrideTz.trim() !== "") {
    if (isValidTimeZone(overrideTz)) return overrideTz;
    safeZone(overrideTz); // one-time warning for the invalid override
  }
  return safeZone(userTz);
}

/** "HH:mm" -> minutes after midnight; invalid -> 0. */
export function parseResetTime(value: string | null | undefined): number {
  if (!value) return 0;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
}

function toDate(instant: Instant): Date {
  return instant instanceof Date ? instant : new Date(instant);
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function tradingDayKey(instant: Instant, userTz: string, resetOverride?: ResetOverride | null): string {
  const zone = resolveZone(resetOverride?.resetTz, userTz);
  const resetMinutes = parseResetTime(resetOverride?.resetTime);
  const date = toDate(instant);
  const parts = getFormatter(zone)!.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  const year = get("year");
  const month = get("month");
  const day = get("day");
  const hour = get("hour") % 24; // defensive: never treat "24" as a valid hour
  const minute = get("minute");
  // Before the reset the instant belongs to the previous start date. A reset at 12:00 or later
  // names the session by its end date (the broker's trade date), one day after it starts.
  const shift = (hour * 60 + minute >= resetMinutes ? 0 : -1) + (resetMinutes >= 12 * 60 ? 1 : 0);
  const named = new Date(Date.UTC(year, month - 1, day + shift));
  return `${named.getUTCFullYear()}-${pad(named.getUTCMonth() + 1)}-${pad(named.getUTCDate())}`;
}

export function isSameTradingDay(a: Instant, b: Instant, tz: string, resetOverride?: ResetOverride | null): boolean {
  return tradingDayKey(a, tz, resetOverride) === tradingDayKey(b, tz, resetOverride);
}

export function nowTradingDayKey(tz: string, resetOverride?: ResetOverride | null, now: Date = new Date()): string {
  return tradingDayKey(now, tz, resetOverride);
}

/** The first minute after `now` that belongs to the next trading day (the next reset instant). */
export function nextResetInstant(now: Instant, userTz: string, resetOverride?: ResetOverride | null): Date {
  const MINUTE = 60_000;
  const keyAt = (minute: number) => tradingDayKey(minute * MINUTE, userTz, resetOverride);
  let before = Math.floor(toDate(now).getTime() / MINUTE);
  const current = keyAt(before);
  // Hourly steps find the first change, then bisect it. Asking the key itself keeps DST right.
  let after = before + 60;
  while (keyAt(after) === current) {
    before = after;
    after += 60;
  }
  while (after - before > 1) {
    const mid = Math.floor((before + after) / 2);
    if (keyAt(mid) === current) before = mid;
    else after = mid;
  }
  return new Date(after * MINUTE);
}

/** Documented fallback when preferences failed to load: the runtime zone (flagged), else UTC. */
export function fallbackTimeZone(): string {
  let runtime: string | undefined;
  try {
    runtime = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    runtime = undefined;
  }
  return isValidTimeZone(runtime) ? runtime : FALLBACK_TZ;
}

export interface TradingDaySelection {
  ready: boolean;
  tz: string | null;
  /** true when tz is NOT the user's preference (load failed / missing / invalid) */
  isFallback: boolean;
  todayKey: string | null;
  key: (instant: Instant, resetOverride?: ResetOverride | null) => string | null;
}

/**
 * Pure selector behind `useTradingDay` (D8/S9). Before preferences have loaded it is not ready and
 * returns null keys (never a silent UTC). After load it uses the preference tz; if the load failed
 * or the tz is missing/invalid it uses `fallbackTimeZone()` and flags `isFallback: true`.
 */
export function selectTradingDay(
  preferences: { timezone?: string | null } | null | undefined,
  loaded: boolean,
  now: Date = new Date(),
): TradingDaySelection {
  if (!loaded) {
    return { ready: false, tz: null, isFallback: false, todayKey: null, key: () => null };
  }
  const pref = preferences?.timezone;
  const usePref = isValidTimeZone(pref);
  const tz = usePref ? pref : fallbackTimeZone();
  return {
    ready: true,
    tz,
    isFallback: !usePref,
    todayKey: tradingDayKey(now, tz),
    key: (instant, resetOverride) => tradingDayKey(instant, tz, resetOverride),
  };
}
