import { describe, it, expect } from "vitest";
import { calculateSidePerformance, calculateCostSummary, calculateAssetPerformance } from "@/lib/analyticsMath";
import type { Trade } from "@/store/useTradeStore";

function makeTrade(overrides: Partial<Trade> = {}): Trade {
  return {
    id: "t-1",
    accountId: "acc-1",
    asset: "BTC-PERP",
    lotSize: 1,
    pnl: 100,
    result: "Win",
    setup: "Unrated",
    confluences: [],
    emotion: "Calm",
    mistake: "None",
    notes: "",
    date: "2026-12-16T10:00:00.000Z",
    riskAmount: 50,
    rMultiple: 2,
    riskIsEstimated: false,
    ...overrides,
  };
}

describe("calculateSidePerformance", () => {
  it("groups Long and Short trades separately and leaves legacy null-side trades unspecified", () => {
    const trades: Trade[] = [
      makeTrade({ id: "1", side: "Long", pnl: 200, result: "Win" }),
      makeTrade({ id: "2", side: "Long", pnl: -100, result: "Loss" }),
      makeTrade({ id: "3", side: "Long", pnl: 0, result: "Break Even" }),
      makeTrade({ id: "4", side: "Short", pnl: 300, result: "Win" }),
      makeTrade({ id: "5", side: "Short", pnl: 150, result: "Win" }),
      makeTrade({ id: "6", side: null, pnl: 500, result: "Win" }),
      makeTrade({ id: "7", side: undefined, pnl: -50, result: "Loss" }),
    ];

    const summary = calculateSidePerformance(trades);
    expect(summary.long).toEqual({
      count: 3,
      wins: 1,
      losses: 1,
      winRate: 50, // Break Even excluded
      netPnl: 100,
    });
    expect(summary.short).toEqual({
      count: 2,
      wins: 2,
      losses: 0,
      winRate: 100,
      netPnl: 450,
    });
    expect(summary.unspecifiedCount).toBe(2);
  });

  it("handles empty trade list cleanly", () => {
    expect(calculateSidePerformance([])).toEqual({
      long: { count: 0, wins: 0, losses: 0, winRate: 0, netPnl: 0 },
      short: { count: 0, wins: 0, losses: 0, winRate: 0, netPnl: 0 },
      unspecifiedCount: 0,
    });
  });
});

describe("calculateCostSummary", () => {
  it("aggregates totalFees, totalFunding, and totalGrossPnl across mixed legacy and cost-tracked trades", () => {
    const trades: Trade[] = [
      makeTrade({ id: "1", grossPnl: 200, fee: 6.5, funding: -3.5, pnl: 190 }),
      makeTrade({ id: "2", grossPnl: -80, fee: 4, funding: 2, pnl: -82 }),
      // Legacy trade without cost fields
      makeTrade({ id: "3", grossPnl: null, fee: 0, funding: 0, pnl: 120 }),
      makeTrade({ id: "4", pnl: 50 }),
    ];

    const summary = calculateCostSummary(trades);
    expect(summary.totalFees).toBe(10.5);
    expect(summary.totalFunding).toBe(-1.5);
    expect(summary.totalGrossPnl).toBe(290); // 200 - 80 + 120 + 50
    expect(summary.tradesWithCostData).toBe(2);
    // Invariant: totalGrossPnl - totalFees + totalFunding === sum(pnl)
    const sumNet = trades.reduce((acc, t) => acc + t.pnl, 0);
    expect(Number((summary.totalGrossPnl - summary.totalFees + summary.totalFunding).toFixed(2))).toBe(sumNet);
  });

  it("returns zeros for empty trades", () => {
    expect(calculateCostSummary([])).toEqual({
      totalFees: 0,
      totalFunding: 0,
      totalGrossPnl: 0,
      tradesWithCostData: 0,
    });
  });
});

describe("calculateAssetPerformance", () => {
  it("merges root symbols, sorts by net PnL, sums fees and averages only rated R", () => {
    const rows = calculateAssetPerformance([
      makeTrade({ asset: "BTC-PERP", pnl: -100, result: "Loss", fee: 2 }),
      makeTrade({ asset: "BTC", pnl: 50, fee: 1.5 }),
      makeTrade({ asset: "MNQH7", pnl: 200, riskAmount: 100 }),
      makeTrade({ asset: "mnq", pnl: 100, riskAmount: undefined }),
      makeTrade({ asset: "MGC", pnl: -10, result: "Loss", riskAmount: undefined }),
    ]);
    expect(rows.map((r) => r.asset)).toEqual(["MNQ", "MGC", "BTC"]);
    expect(rows[0]).toEqual({ asset: "MNQ", count: 2, winRate: 100, netPnl: 300, avgR: 2, totalFees: 0 });
    expect(rows[1].avgR).toBeNull();
    expect(rows[2]).toEqual({ asset: "BTC", count: 2, winRate: 50, netPnl: -50, avgR: -0.5, totalFees: 3.5 });
  });
});
