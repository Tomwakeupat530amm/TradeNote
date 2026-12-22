import { describe, it, expect } from "vitest";
import type { Trade } from "@/store/useTradeStore";
import { UNRATED } from "@/lib/psychology";
import {
  calculateCleanEdgeComparison,
  calculateDayOfWeekPerformance,
} from "@/lib/analyticsMath";

function makeTrade(overrides: Partial<Trade> = {}): Trade {
  const pnl = overrides.pnl ?? 100;
  return {
    id: "t-1",
    accountId: "acc-1",
    asset: "MNQ",
    lotSize: 1,
    pnl,
    result: overrides.result ?? (pnl > 0 ? "Win" : pnl < 0 ? "Loss" : "Break Even"),
    setup: UNRATED,
    confluences: [],
    emotion: "Calm",
    mistake: "None",
    notes: "",
    date: "2026-12-14T15:00:00Z", // Monday
    riskAmount: 100,
    rMultiple: pnl / 100,
    riskIsEstimated: false,
    ...overrides,
  };
}

describe("calculateCleanEdgeComparison", () => {
  it("returns zeros for an empty trade list", () => {
    expect(calculateCleanEdgeComparison([])).toEqual({
      actualPnl: 0,
      actualWinRate: 0,
      totalTrades: 0,
      cleanTradesCount: 0,
      cleanPnl: 0,
      cleanWinRate: 0,
      mistakeTradesCount: 0,
      mistakeImpactDollar: 0,
    });
  });

  it("compares actual performance vs clean (no-mistake) trades and excludes Break Even from win rate", () => {
    const trades: Trade[] = [
      // Clean trades: None, UNRATED, empty, whitespace -> all count as clean
      makeTrade({ id: "c1", pnl: 400, mistake: "None" }),
      makeTrade({ id: "c2", pnl: 300, mistake: UNRATED }),
      makeTrade({ id: "c3", pnl: -100, mistake: "" }),
      makeTrade({ id: "c4", pnl: 0, mistake: "   ", result: "Break Even" }),
      // Mistake trades
      makeTrade({ id: "m1", pnl: -500, mistake: "FOMO" }),
      makeTrade({ id: "m2", pnl: -250, mistake: "Moved SL" }),
    ];

    const res = calculateCleanEdgeComparison(trades);
    // Actual: 400 + 300 - 100 + 0 - 500 - 250 = -150; decisive = 5 (2W, 3L) => 40%
    // Clean: 400 + 300 - 100 + 0 = 600; decisive = 3 (2W, 1L) => 67%
    // Mistake impact: -150 - 600 = -750
    expect(res).toEqual({
      actualPnl: -150,
      actualWinRate: 40,
      totalTrades: 6,
      cleanTradesCount: 4,
      cleanPnl: 600,
      cleanWinRate: 67,
      mistakeTradesCount: 2,
      mistakeImpactDollar: -750,
    });
  });

  it("handles zero mistake trades cleanly with mistakeImpactDollar = 0", () => {
    const trades: Trade[] = [
      makeTrade({ id: "1", pnl: 250, mistake: "None" }),
      makeTrade({ id: "2", pnl: -100, mistake: UNRATED }),
    ];
    const res = calculateCleanEdgeComparison(trades);
    expect(res.mistakeTradesCount).toBe(0);
    expect(res.cleanTradesCount).toBe(2);
    expect(res.actualPnl).toBe(150);
    expect(res.cleanPnl).toBe(150);
    expect(res.mistakeImpactDollar).toBe(0);
    expect(res.actualWinRate).toBe(50);
    expect(res.cleanWinRate).toBe(50);
  });

  it("reflects positive mistakeImpactDollar if mistake-tagged trades happened to make money", () => {
    const trades: Trade[] = [
      makeTrade({ id: "1", pnl: 100, mistake: "None" }),
      makeTrade({ id: "2", pnl: 300, mistake: "Overleveraged" }),
    ];
    const res = calculateCleanEdgeComparison(trades);
    expect(res.actualPnl).toBe(400);
    expect(res.cleanPnl).toBe(100);
    expect(res.mistakeImpactDollar).toBe(300);
    expect(res.mistakeTradesCount).toBe(1);
  });
});

describe("calculateDayOfWeekPerformance", () => {
  it("returns 7 ordered buckets Monday -> Sunday with zeros when trades are empty", () => {
    const result = calculateDayOfWeekPerformance([], { tz: "UTC" });
    expect(result.map((b) => b.dayKey)).toEqual(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);
    for (const bucket of result) {
      expect(bucket).toMatchObject({ netPnl: 0, tradeCount: 0, wins: 0, losses: 0, winRate: 0 });
    }
  });

  it("aggregates weekdays accurately and aligns overnight prop trades via tradingDayKey (not local getDay)", () => {
    // Vest / futures reset at 20:00 America/New_York (the session is named by its end date):
    // 2026-12-14T19:30:00-05:00 (= 2026-12-15T00:30:00Z, Wed in VN/UTC!) -> trading day 2026-12-14 (Monday, the date the session ends)
    // 2026-12-14T20:30:00-05:00 (= 2026-12-15T01:30:00Z) -> trading day 2026-12-15 (Tuesday!)
    // 2026-12-17T21:00:00-05:00 -> trading day 2026-12-18 (Friday!)
    // 2026-12-18T21:00:00-05:00 -> trading day 2026-12-19 (Saturday!)
    // 2026-12-19T21:00:00-05:00 -> trading day 2026-12-20 (Sunday!)
    const trades: Trade[] = [
      makeTrade({ id: "m1", date: "2026-12-14T19:30:00-05:00", pnl: 500 }),
      makeTrade({ id: "m2", date: "2026-12-14T18:00:00-05:00", pnl: 0, result: "Break Even" }),
      makeTrade({ id: "t1", date: "2026-12-14T20:30:00-05:00", pnl: -200 }),
      makeTrade({ id: "t2", date: "2026-12-15T10:00:00-05:00", pnl: 100 }),
      makeTrade({ id: "f1", date: "2026-12-17T21:00:00-05:00", pnl: 300 }),
      makeTrade({ id: "sat1", date: "2026-12-18T21:00:00-05:00", pnl: -75 }),
      makeTrade({ id: "sun1", date: "2026-12-19T21:00:00-05:00", pnl: 125 }),
    ];

    const buckets = calculateDayOfWeekPerformance(trades, {
      tz: "Asia/Ho_Chi_Minh",
      resetOverride: { resetTime: "20:00", resetTz: "America/New_York" },
    });

    const byKey = Object.fromEntries(buckets.map((b) => [b.dayKey, b]));
    // Monday: +500 (Win) and 0 (BE) -> tradeCount 2, wins 1, losses 0, winRate 100% (BE excluded)
    expect(byKey.mon).toEqual({
      dayKey: "mon",
      netPnl: 500,
      tradeCount: 2,
      wins: 1,
      losses: 0,
      winRate: 100,
    });
    // Tuesday: -200 (Loss) and +100 (Win) -> net -100, tradeCount 2, wins 1, losses 1, winRate 50%
    expect(byKey.tue).toEqual({
      dayKey: "tue",
      netPnl: -100,
      tradeCount: 2,
      wins: 1,
      losses: 1,
      winRate: 50,
    });
    expect(byKey.wed).toMatchObject({ netPnl: 0, tradeCount: 0, winRate: 0 });
    expect(byKey.thu).toMatchObject({ netPnl: 0, tradeCount: 0, winRate: 0 });
    expect(byKey.fri).toEqual({
      dayKey: "fri",
      netPnl: 300,
      tradeCount: 1,
      wins: 1,
      losses: 0,
      winRate: 100,
    });
    expect(byKey.sat).toEqual({
      dayKey: "sat",
      netPnl: -75,
      tradeCount: 1,
      wins: 0,
      losses: 1,
      winRate: 0,
    });
    expect(byKey.sun).toEqual({
      dayKey: "sun",
      netPnl: 125,
      tradeCount: 1,
      wins: 1,
      losses: 0,
      winRate: 100,
    });
  });

  it("skips trades with invalid dates without throwing", () => {
    const trades: Trade[] = [
      makeTrade({ id: "bad", date: "not-a-date", pnl: 999 }),
      makeTrade({ id: "ok", date: "2026-12-16T12:00:00Z", pnl: 200 }), // Wednesday
    ];
    const buckets = calculateDayOfWeekPerformance(trades, { tz: "UTC" });
    const wed = buckets.find((b) => b.dayKey === "wed");
    expect(wed).toMatchObject({ netPnl: 200, tradeCount: 1, wins: 1, losses: 0, winRate: 100 });
    expect(buckets.reduce((sum, b) => sum + b.tradeCount, 0)).toBe(1);
  });
});
