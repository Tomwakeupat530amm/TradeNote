import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { aggregateTradingHabits } from "@/lib/aiCoachAggregator";
import { parseAiCoachPayload, AGGREGATOR_FITS_PAYLOAD } from "@/lib/aiCoachSchema";
import { UNRATED } from "@/lib/psychology";
import type { Trade } from "@/store/useTradeStore";

function makeTrade(overrides: Partial<Trade> = {}): Trade {
  return {
    id: "t-1",
    accountId: "acc-vest",
    asset: "BTC-PERP",
    lotSize: 1,
    pnl: 100,
    result: "Win",
    setup: UNRATED,
    confluences: [],
    emotion: "Calm",
    mistake: "None",
    notes: "",
    date: "2026-12-16T10:00:00.000Z",
    riskAmount: 50,
    rMultiple: 2,
    riskIsEstimated: false,
    session: "New York",
    ...overrides,
  };
}

describe("aiCoachAggregator account-aware multi-market payload", () => {
  it("includes accountType, drawdownMode, sidePerformance, totalFees, totalFunding and passes strict schema", () => {
    expect(AGGREGATOR_FITS_PAYLOAD).toBe(true);

    const trades: Trade[] = [
      makeTrade({ id: "1", asset: "BTC-PERP", side: "Long", pnl: 190, grossPnl: 200, fee: 6, funding: -4 }),
      makeTrade({ id: "2", asset: "ETH-PERP", side: "Short", pnl: -105, result: "Loss", grossPnl: -100, fee: 4, funding: -1 }),
      makeTrade({ id: "3", asset: "SOL-PERP", side: null, pnl: 50, fee: 0, funding: 2.5 }),
    ];

    const aggregated = aggregateTradingHabits(trades, {
      name: "Vest 1-Step $25K",
      type: "Vest - Challenge",
      drawdownMode: "Static",
    });

    expect(aggregated.accountName).toBe("Vest 1-Step $25K");
    expect(aggregated.accountType).toBe("Vest - Challenge");
    expect(aggregated.drawdownMode).toBe("Static");
    expect(aggregated.setupPerformance).toEqual({});
    expect(aggregated.sidePerformance).toEqual({
      Long: { count: 1, winRate: 100, pnl: 190 },
      Short: { count: 1, winRate: 0, pnl: -105 },
    });
    expect(aggregated.totalFees).toBe(10);
    expect(aggregated.totalFunding).toBe(-2.5);

    expect(parseAiCoachPayload({ ...aggregated, locale: "vi" }).success).toBe(true);
    expect(parseAiCoachPayload({ ...aggregated, locale: "en" }).success).toBe(true);
  });

  it("remains backward compatible with string accountName and omits sidePerformance when no trade has side", () => {
    const trades: Trade[] = [
      makeTrade({ id: "1", asset: "MNQ", setup: "Breakout", side: null, pnl: 200 }),
    ];
    const aggregated = aggregateTradingHabits(trades, "Topstep 50k");
    expect(aggregated.accountName).toBe("Topstep 50k");
    expect(aggregated.accountType).toBeUndefined();
    expect(aggregated.sidePerformance).toBeUndefined();
    expect(aggregated.setupPerformance).toEqual({
      Breakout: { count: 1, winRate: 100, pnl: 200 },
    });
    expect(parseAiCoachPayload({ ...aggregated, locale: "en" }).success).toBe(true);
  });

  it("ai-coach route prompt does not hardcode MNQ/XAUUSD and analyzes asset / side / session", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src/app/api/ai-coach/route.ts"), "utf8");
    expect(src).not.toContain("MNQ/NQ Futures");
    expect(src).not.toContain("MNQ Futures");
    expect(src).toContain("assetPerformance");
    expect(src).toContain("sidePerformance");
    expect(src).toContain("accountType");
    expect(src).toContain("drawdownMode");
  });
});
