import { describe, it, expect } from "vitest";
import type { Trade } from "@/store/useTradeStore";
import {
  calculateDailyPnLSeries,
  filterTradesByTimeframe,
  groupTradesByTradingDay,
} from "@/lib/analyticsMath";

function makeTrade(id: string, date: string, pnl: number): Trade {
  return {
    id,
    accountId: "acc-1",
    asset: "BTC-PERP",
    lotSize: 1,
    pnl,
    result: pnl > 0 ? "Win" : pnl < 0 ? "Loss" : "Break Even",
    setup: "",
    confluences: [],
    emotion: "Calm",
    mistake: "None",
    notes: "",
    date,
    riskAmount: 100,
    rMultiple: pnl / 100,
    riskIsEstimated: false,
  };
}

describe("analyticsMath & calendar tradingDayKey synchronization", () => {
  it("groups trades across 20:00 America/New_York boundary (Vest) accurately in Daily PnL and Calendar", () => {
    // 2026-12-15T19:30:00-05:00 = 2026-12-16T00:30:00Z (07:30 Dec 16 in VN) -> trading day 2026-12-15
    // 2026-12-15T20:30:00-05:00 = 2026-12-16T01:30:00Z (08:30 Dec 16 in VN) -> trading day 2026-12-16
    const tBefore = makeTrade("t1", "2026-12-15T19:30:00-05:00", 400);
    const tAfter = makeTrade("t2", "2026-12-15T20:30:00-05:00", -150);
    const opts = {
      tz: "Asia/Ho_Chi_Minh",
      resetOverride: { resetTime: "20:00", resetTz: "America/New_York" },
    };

    const series = calculateDailyPnLSeries([tBefore, tAfter], opts);
    expect(series).toHaveLength(2);
    expect(series[0]).toMatchObject({ date: "2026-12-15", formattedDate: "Dec 15", pnl: 400, tradeCount: 1, wins: 1, losses: 0 });
    expect(series[1]).toMatchObject({ date: "2026-12-16", formattedDate: "Dec 16", pnl: -150, tradeCount: 1, wins: 0, losses: 1 });

    const cal = groupTradesByTradingDay([tBefore, tAfter], opts.tz, opts.resetOverride);
    expect(Object.keys(cal).sort()).toEqual(["2026-12-15", "2026-12-16"]);
    expect(cal["2026-12-15"].pnl).toBe(400);
    expect(cal["2026-12-16"].pnl).toBe(-150);
  });

  it("groups trades across 00:00 UTC boundary accurately even when user timezone is Asia/Ho_Chi_Minh", () => {
    // Both timestamps fall on 2026-12-16 in Asia/Ho_Chi_Minh (06:30 and 07:30),
    // but with resetTz = UTC, they belong to 2026-12-15 and 2026-12-16 respectively.
    const t1 = makeTrade("u1", "2026-12-15T23:30:00Z", 250);
    const t2 = makeTrade("u2", "2026-12-16T00:30:00Z", 500);
    const opts = {
      tz: "Asia/Ho_Chi_Minh",
      resetOverride: { resetTime: "00:00", resetTz: "UTC" },
    };

    const series = calculateDailyPnLSeries([t1, t2], opts);
    expect(series.map((s) => s.date)).toEqual(["2026-12-15", "2026-12-16"]);
    expect(series.map((s) => s.formattedDate)).toEqual(["Dec 15", "Dec 16"]);
    expect(series[0].pnl).toBe(250);
    expect(series[1].pnl).toBe(500);
  });

  it("filterTradesByTimeframe respects tradingDayKey for today, week, month, and 30days around 20:00 NY reset", () => {
    // Reference `now`: 2026-12-15T21:00:00-05:00 -> tradingDayKey is "2026-12-16" (Wednesday)
    // Week start (Monday) is "2026-12-14", Month is "2026-12".
    const now = new Date("2026-12-15T21:00:00-05:00");
    const opts = {
      tz: "Asia/Ho_Chi_Minh",
      resetOverride: { resetTime: "20:00", resetTz: "America/New_York" },
      now,
    };

    const tPrevMonth = makeTrade("m0", "2026-11-30T19:00:00-05:00", 100); // trading day 2026-11-30
    const tPrevWeek = makeTrade("w0", "2026-12-12T21:00:00-05:00", 100);  // trading day 2026-12-13 (Sunday)
    const tMonday = makeTrade("w1", "2026-12-15T19:30:00-05:00", 100);    // trading day 2026-12-15 (Tuesday)
    const tToday = makeTrade("d1", "2026-12-15T20:30:00-05:00", 100);     // trading day 2026-12-16 (Wednesday = today)
    const all = [tPrevMonth, tPrevWeek, tMonday, tToday];

    expect(filterTradesByTimeframe(all, "today", opts).map((t) => t.id)).toEqual(["d1"]);
    expect(filterTradesByTimeframe(all, "week", opts).map((t) => t.id)).toEqual(["w1", "d1"]);
    expect(filterTradesByTimeframe(all, "month", opts).map((t) => t.id)).toEqual(["w0", "w1", "d1"]);
    expect(filterTradesByTimeframe(all, "30days", opts).map((t) => t.id)).toEqual(["m0", "w0", "w1", "d1"]);
  });

  it("filterTradesByTimeframe handles month rollover across 00:00 UTC boundary", () => {
    // now = 2026-12-01T00:15:00Z (07:15 Dec 1 in VN) -> UTC trading day is "2026-12-01"
    // Trade at 2026-11-30T23:45:00Z (06:45 Dec 1 in VN!) -> UTC trading day is "2026-11-30" (NOT December!)
    const now = new Date("2026-12-01T00:15:00Z");
    const opts = {
      tz: "Asia/Ho_Chi_Minh",
      resetOverride: { resetTime: "00:00", resetTz: "UTC" },
      now,
    };

    const tNov = makeTrade("nov", "2026-11-30T23:45:00Z", 100);
    const tDec = makeTrade("dec", "2026-12-01T00:05:00Z", 200);

    expect(filterTradesByTimeframe([tNov, tDec], "month", opts).map((t) => t.id)).toEqual(["dec"]);
    expect(filterTradesByTimeframe([tNov, tDec], "today", opts).map((t) => t.id)).toEqual(["dec"]);
  });
});
