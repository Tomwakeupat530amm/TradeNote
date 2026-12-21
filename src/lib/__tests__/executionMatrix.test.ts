import { describe, it, expect } from "vitest";
import type { Trade } from "@/store/useTradeStore";
import { UNRATED } from "@/lib/psychology";
import {
  isDisciplineMistake,
  calculateExecutionMatrix,
  calculateEquityComparisonSeries,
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
    date: "2026-12-14T15:00:00Z",
    riskAmount: 100,
    rMultiple: pnl / 100,
    riskIsEstimated: false,
    ...overrides,
  };
}

describe("isDisciplineMistake", () => {
  it("distinguishes explicit mistakes from None, UNRATED, and blank/whitespace values", () => {
    expect(isDisciplineMistake({ mistake: "FOMO" })).toBe(true);
    expect(isDisciplineMistake({ mistake: "Moved SL" })).toBe(true);
    expect(isDisciplineMistake({ mistake: "None" })).toBe(false);
    expect(isDisciplineMistake({ mistake: UNRATED })).toBe(false);
    expect(isDisciplineMistake({ mistake: "" })).toBe(false);
    expect(isDisciplineMistake({ mistake: "   " })).toBe(false);
  });
});

describe("calculateExecutionMatrix", () => {
  it("returns zeroed quadrants for an empty trade list", () => {
    expect(calculateExecutionMatrix([])).toEqual({
      disciplinedWin: { count: 0, pnl: 0, sharePercent: 0 },
      disciplinedLoss: { count: 0, pnl: 0, sharePercent: 0 },
      mistakeLoss: { count: 0, pnl: 0, sharePercent: 0 },
      mistakeWin: { count: 0, pnl: 0, sharePercent: 0 },
      ratedDecisiveCount: 0,
      breakEvenCount: 0,
      unratedCount: 0,
      totalTrades: 0,
    });
  });

  it("buckets rated decisive trades into 4 quadrants and excludes unrated and break-even trades accurately", () => {
    const trades: Trade[] = [
      // Disciplined wins (2)
      makeTrade({ id: "dw1", pnl: 300.25, mistake: "None" }),
      makeTrade({ id: "dw2", pnl: 199.75, mistake: "None" }),
      // Disciplined loss (1)
      makeTrade({ id: "dl1", pnl: -150, mistake: "None" }),
      // Mistake loss (2)
      makeTrade({ id: "ml1", pnl: -250, mistake: "FOMO" }),
      makeTrade({ id: "ml2", pnl: -100, mistake: "Revenge" }),
      // Lucky mistake win (1)
      makeTrade({ id: "mw1", pnl: 420, mistake: "Overleveraged" }),
      // Rated break-even (2: one None, one explicit mistake)
      makeTrade({ id: "be1", pnl: 0, mistake: "None", result: "Break Even" }),
      makeTrade({ id: "be2", pnl: 0, mistake: "Early Exit", result: "Break Even" }),
      // Unrated CSV imports (3: UNRATED, empty, whitespace) — must NEVER count as disciplined
      makeTrade({ id: "u1", pnl: 500, mistake: UNRATED }),
      makeTrade({ id: "u2", pnl: -200, mistake: "" }),
      makeTrade({ id: "u3", pnl: 0, mistake: "   ", result: "Break Even" }),
    ];

    const res = calculateExecutionMatrix(trades);

    // 6 rated decisive trades: 2/6=33%, 1/6=17%, 2/6=33%, 1/6=17%
    expect(res).toEqual({
      disciplinedWin: { count: 2, pnl: 500, sharePercent: 33 },
      disciplinedLoss: { count: 1, pnl: -150, sharePercent: 17 },
      mistakeLoss: { count: 2, pnl: -350, sharePercent: 33 },
      mistakeWin: { count: 1, pnl: 420, sharePercent: 17 },
      ratedDecisiveCount: 6,
      breakEvenCount: 2,
      unratedCount: 3,
      totalTrades: 11,
    });
  });

  it("handles accounts where all trades are unrated without falsifying disciplined counts", () => {
    const trades: Trade[] = [
      makeTrade({ id: "u1", pnl: 250, mistake: UNRATED }),
      makeTrade({ id: "u2", pnl: -100, mistake: "" }),
    ];

    const res = calculateExecutionMatrix(trades);
    expect(res.unratedCount).toBe(2);
    expect(res.ratedDecisiveCount).toBe(0);
    expect(res.breakEvenCount).toBe(0);
    expect(res.disciplinedWin).toEqual({ count: 0, pnl: 0, sharePercent: 0 });
    expect(res.disciplinedLoss).toEqual({ count: 0, pnl: 0, sharePercent: 0 });
    expect(res.mistakeWin).toEqual({ count: 0, pnl: 0, sharePercent: 0 });
    expect(res.mistakeLoss).toEqual({ count: 0, pnl: 0, sharePercent: 0 });
  });
});

describe("calculateEquityComparisonSeries", () => {
  it("returns empty points and initial balance when trades list is empty", () => {
    expect(calculateEquityComparisonSeries([], 50000)).toEqual({
      points: [],
      hasAnyMistake: false,
      finalBalance: 50000,
      finalCleanBalance: 50000,
      finalGap: 0,
    });
  });

  it("sorts chronologically and diverges cleanBalance only on explicit mistakes", () => {
    const trades: Trade[] = [
      // Deliberately out of chronological order
      makeTrade({ id: "t3", date: "2026-12-16T10:00:00Z", pnl: 300, mistake: UNRATED }),
      makeTrade({ id: "t1", date: "2026-12-14T10:00:00Z", pnl: 400.1, mistake: "None" }),
      makeTrade({ id: "t2", date: "2026-12-15T10:00:00Z", pnl: -250.35, mistake: "FOMO" }),
      makeTrade({ id: "t4", date: "2026-12-17T10:00:00Z", pnl: 150, mistake: "Overleveraged" }),
    ];

    const res = calculateEquityComparisonSeries(trades, 10000);
    expect(res.hasAnyMistake).toBe(true);
    expect(res.points).toHaveLength(4);

    // Point 1 (None, +400.10): actual 10400.1, clean 10400.1, gap 0
    expect(res.points[0]).toMatchObject({
      rawDate: "2026-12-14T10:00:00Z",
      balance: 10400.1,
      cleanBalance: 10400.1,
      gap: 0,
      hasMistake: false,
    });
    // Point 2 (FOMO, -250.35): actual 10149.75, clean 10400.1, gap -250.35
    expect(res.points[1]).toMatchObject({
      rawDate: "2026-12-15T10:00:00Z",
      balance: 10149.75,
      cleanBalance: 10400.1,
      gap: -250.35,
      hasMistake: true,
    });
    // Point 3 (UNRATED, +300): actual 10449.75, clean 10700.1, gap -250.35
    expect(res.points[2]).toMatchObject({
      rawDate: "2026-12-16T10:00:00Z",
      balance: 10449.75,
      cleanBalance: 10700.1,
      gap: -250.35,
      hasMistake: false,
    });
    // Point 4 (Overleveraged lucky win, +150): actual 10599.75, clean 10700.1, gap -100.35
    expect(res.points[3]).toMatchObject({
      rawDate: "2026-12-17T10:00:00Z",
      balance: 10599.75,
      cleanBalance: 10700.1,
      gap: -100.35,
      hasMistake: true,
    });

    expect(res.finalBalance).toBe(10599.75);
    expect(res.finalCleanBalance).toBe(10700.1);
    expect(res.finalGap).toBe(-100.35);
  });

  it("keeps hasAnyMistake false and gap 0 when no trades have explicit mistakes", () => {
    const trades: Trade[] = [
      makeTrade({ id: "t1", date: "2026-12-14T10:00:00Z", pnl: 200, mistake: "None" }),
      makeTrade({ id: "t2", date: "2026-12-15T10:00:00Z", pnl: -50, mistake: UNRATED }),
    ];

    const res = calculateEquityComparisonSeries(trades, 50000);
    expect(res.hasAnyMistake).toBe(false);
    expect(res.points.every((p) => p.balance === p.cleanBalance && p.gap === 0 && !p.hasMistake)).toBe(true);
    expect(res.finalBalance).toBe(50150);
    expect(res.finalCleanBalance).toBe(50150);
    expect(res.finalGap).toBe(0);
  });
});
