import { describe, expect, it } from "vitest";
import {
  calculateHourPerformance,
  calculateTradeNumberPerformance,
  pickEdgeNudge,
  worstHour,
  worstTradeNumberTail,
} from "@/lib/analyticsMath";
import type { Trade } from "@/store/useTradeStore";

const trade = (id: string, date: string, pnl: number, riskAmount: number | null = null) =>
  ({ id, date, pnl, riskAmount }) as Trade;

describe("edge by hour and by trade number", () => {
  it("buckets by hour in the user's timezone with win rate and average R", () => {
    const buckets = calculateHourPerformance(
      [trade("a", "2026-12-14T14:00:00Z", 100, 100), trade("b", "2026-12-14T14:30:00Z", -50)],
      "Asia/Ho_Chi_Minh",
    );
    expect(buckets).toHaveLength(24);
    expect(buckets[21]).toMatchObject({ tradeCount: 2, netPnl: 50, winRate: 50, avgR: 1 });
  });

  it("caps at 5+ and keeps numbers when the list is filtered", () => {
    const history = [1, 2, 3, 4, 5, 6].map((n) => trade(`t${n}`, `2026-12-14T0${n}:00:00Z`, -n));
    const all = calculateTradeNumberPerformance(history, history, { tz: "UTC" });
    expect(all.map((b) => b.tradeCount)).toEqual([1, 1, 1, 1, 2]);
    const filtered = calculateTradeNumberPerformance([history[3]], history, { tz: "UTC" });
    expect(filtered.map((b) => b.tradeCount)).toEqual([0, 0, 0, 1, 0]);
  });

  it("concludes only for a losing group of at least 10 trades", () => {
    const days = (count: number, pnl: number) =>
      Array.from({ length: count }, (_, i) => {
        const day = `2026-12-${String(i + 1).padStart(2, "0")}`;
        return [trade(`a${i}`, `${day}T09:00:00Z`, 100), trade(`b${i}`, `${day}T21:00:00Z`, pnl)];
      }).flat();
    const tail = (list: Trade[]) => worstTradeNumberTail(calculateTradeNumberPerformance(list, list, { tz: "UTC" }));
    expect(tail(days(10, -5))).toEqual({ from: 2, tradeCount: 10, netPnl: -50 });
    expect(tail(days(9, -5))).toBeNull();
    expect(tail(days(10, 5))).toBeNull();
    expect(worstHour(calculateHourPerformance(days(10, -5), "UTC"))).toMatchObject({ key: 21, netPnl: -50 });
    expect(worstHour(calculateHourPerformance(days(9, -5), "UTC"))).toBeNull();
  });

  it("averages the losing tail in R, and in dollars when no risk is set", () => {
    const history = (risk: number | null) =>
      Array.from({ length: 10 }, (_, i) => {
        const day = `2026-12-${String(i + 1).padStart(2, "0")}`;
        return [trade(`a${i}`, `${day}T09:00:00Z`, 100, risk), trade(`b${i}`, `${day}T10:00:00Z`, -50, risk)];
      }).flat();
    const pick = (list: Trade[]) => pickEdgeNudge(list, { tz: "UTC", todayCount: 1, now: new Date("2026-12-22T15:00:00Z") });
    expect(pick(history(100))).toEqual({ kind: "number", next: 2, from: 2, avgR: -0.5, avgPnl: -50 });
    expect(pick(history(null))).toMatchObject({ avgR: null, avgPnl: -50 });
  });
});
