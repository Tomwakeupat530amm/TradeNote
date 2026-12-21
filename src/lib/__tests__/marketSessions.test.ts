import { describe, it, expect } from "vitest";
import { computeMarketSessionsTimeline } from "@/lib/marketSessions";

describe("computeMarketSessionsTimeline", () => {
  it("computes winter DST segments accurately in Asia/Ho_Chi_Minh including midnight wrap-around for New York", () => {
    // Thursday 2026-01-15 14:30 UTC = 21:30 Asia/Ho_Chi_Minh (ICT, UTC+7)
    // Sydney (AEDT, UTC+11): 07:00-16:00 AEDT -> 03:00-12:00 ICT (180..720), local 01:30 Fri -> closed
    // Tokyo (JST, UTC+9): 09:00-18:00 JST -> 07:00-16:00 ICT (420..960), local 23:30 Thu -> closed
    // London (GMT, UTC+0): 08:00-17:00 GMT -> 15:00-24:00 ICT (900..1440), local 14:30 Thu -> OPEN
    // New York (EST, UTC-5): 08:00-17:00 EST -> 20:00-05:00 ICT -> [0..300] & [1200..1440], local 09:30 Thu -> OPEN
    const now = new Date("2026-01-15T14:30:00Z");
    const tl = computeMarketSessionsTimeline(now, "Asia/Ho_Chi_Minh");

    expect(tl.displayTz).toBe("Asia/Ho_Chi_Minh");
    expect(tl.currentMinute).toBe(21 * 60 + 30);
    expect(tl.currentTimeLabel).toBe("21:30");
    expect(tl.isWeekend).toBe(false);
    expect(tl.openSessionIds).toEqual(["london", "new_york"]);

    const byId = Object.fromEntries(tl.sessions.map((s) => [s.id, s]));

    expect(byId.sydney.isOpen).toBe(false);
    expect(byId.sydney.segments).toEqual([{ startMinute: 180, endMinute: 720 }]);
    expect(byId.sydney.openLabel).toBe("03:00");
    expect(byId.sydney.closeLabel).toBe("12:00");

    expect(byId.tokyo.isOpen).toBe(false);
    expect(byId.tokyo.segments).toEqual([{ startMinute: 420, endMinute: 960 }]);

    expect(byId.london.isOpen).toBe(true);
    expect(byId.london.segments).toEqual([{ startMinute: 900, endMinute: 1440 }]);
    expect(byId.london.openLabel).toBe("15:00");
    expect(byId.london.closeLabel).toBe("00:00");

    expect(byId.new_york.isOpen).toBe(true);
    expect(byId.new_york.segments).toEqual([
      { startMinute: 0, endMinute: 300 },
      { startMinute: 1200, endMinute: 1440 },
    ]);
    expect(byId.new_york.openLabel).toBe("20:00");
    expect(byId.new_york.closeLabel).toBe("05:00");

    // Next to open: Sydney opens at 07:00 AEDT = 20:00 UTC = 5h 30m (330 min) after 14:30 UTC
    expect(tl.nextSession).toEqual({ id: "sydney", minutesUntilOpen: 330 });
  });

  it("shifts Sydney, London, and New York segments accurately in northern summer DST while Tokyo stays fixed", () => {
    // Wednesday 2026-07-15 12:30 UTC = 19:30 Asia/Ho_Chi_Minh (ICT, UTC+7)
    // Sydney (AEST, UTC+10): 07:00-16:00 AEST -> 04:00-13:00 ICT (240..780), shifted +1h from winter!
    // Tokyo (JST, UTC+9): 09:00-18:00 JST -> 07:00-16:00 ICT (420..960), unchanged!
    // London (BST, UTC+1): 08:00-17:00 BST -> 14:00-23:00 ICT (840..1380), shifted -1h from winter!
    // New York (EDT, UTC-4): 08:00-17:00 EDT -> 19:00-04:00 ICT -> [0..240] & [1140..1440], shifted -1h from winter!
    const now = new Date("2026-07-15T12:30:00Z");
    const tl = computeMarketSessionsTimeline(now, "Asia/Ho_Chi_Minh");

    expect(tl.openSessionIds).toEqual(["london", "new_york"]);
    const byId = Object.fromEntries(tl.sessions.map((s) => [s.id, s]));

    expect(byId.sydney.segments).toEqual([{ startMinute: 240, endMinute: 780 }]);
    expect(byId.tokyo.segments).toEqual([{ startMinute: 420, endMinute: 960 }]);
    expect(byId.london.segments).toEqual([{ startMinute: 840, endMinute: 1380 }]);
    expect(byId.new_york.segments).toEqual([
      { startMinute: 0, endMinute: 240 },
      { startMinute: 1140, endMinute: 1440 },
    ]);

    // Next to open: Sydney opens at 07:00 AEST = 21:00 UTC = 8h 30m (510 min) after 12:30 UTC
    expect(tl.nextSession).toEqual({ id: "sydney", minutesUntilOpen: 510 });
  });

  it("handles Sydney midnight wrap-around when displayTz is UTC", () => {
    // Wednesday 2026-01-14 08:15 UTC
    // Sydney AEDT (UTC+11): 07:00-16:00 AEDT -> 20:00-05:00 UTC -> [0..300] & [1200..1440]
    // Tokyo JST (UTC+9): 09:00-18:00 JST -> 00:00-09:00 UTC (OPEN at 08:15)
    // London GMT (UTC+0): 08:00-17:00 GMT -> 08:00-17:00 UTC (OPEN at 08:15)
    // NY EST (UTC-5): 08:00-17:00 EST -> 13:00-22:00 UTC (opens in 4h 45m = 285m)
    const now = new Date("2026-01-14T08:15:00Z");
    const tl = computeMarketSessionsTimeline(now, "UTC");

    const byId = Object.fromEntries(tl.sessions.map((s) => [s.id, s]));
    expect(byId.sydney.segments).toEqual([
      { startMinute: 0, endMinute: 300 },
      { startMinute: 1200, endMinute: 1440 },
    ]);
    expect(tl.openSessionIds).toEqual(["tokyo", "london"]);
    expect(tl.nextSession).toEqual({ id: "new_york", minutesUntilOpen: 285 });
  });

  it("marks all sessions closed over the weekend and computes nextSession as Monday Sydney open", () => {
    // Saturday 2026-01-17 12:00 UTC
    // Next open is Sydney Monday 2026-01-19 07:00 AEDT = Sunday 2026-01-18 20:00 UTC = 32h (1920m) away
    const sat = new Date("2026-01-17T12:00:00Z");
    const tl = computeMarketSessionsTimeline(sat, "UTC");

    expect(tl.isWeekend).toBe(true);
    expect(tl.openSessionIds).toEqual([]);
    expect(tl.sessions.every((s) => !s.isOpen)).toBe(true);
    expect(tl.nextSession).toEqual({ id: "sydney", minutesUntilOpen: 1920 });
  });

  it("opens Sydney on Sunday evening UTC once Monday morning begins in Australia/Sydney", () => {
    // Sunday 2026-01-18 21:00 UTC = Monday 2026-01-19 08:00 AEDT (Sydney OPEN!)
    // Tokyo local: Monday 06:00 JST (opens in 3h = 180m)
    const sunEvening = new Date("2026-01-18T21:00:00Z");
    const tl = computeMarketSessionsTimeline(sunEvening, "UTC");

    expect(tl.isWeekend).toBe(false);
    expect(tl.openSessionIds).toEqual(["sydney"]);
    expect(tl.nextSession).toEqual({ id: "tokyo", minutesUntilOpen: 180 });
  });

  it("falls back safely to UTC when displayTz is invalid or empty", () => {
    const now = new Date("2026-01-14T10:00:00Z");
    const tl = computeMarketSessionsTimeline(now, "Invalid/Zone");

    expect(tl.displayTz).toBe("UTC");
    expect(tl.currentMinute).toBe(600);
    expect(tl.openSessionIds).toEqual(["london"]);
  });
});
