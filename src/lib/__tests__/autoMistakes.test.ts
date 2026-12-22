import { describe, expect, it } from "vitest";
import { detectAutoMistakes, summarizeAutoMistakes } from "@/lib/autoMistakes";
import type { Account } from "@/store/useAccountStore";
import type { Trade } from "@/store/useTradeStore";

function trade(id: string, time: string, pnl: number, extra: Partial<Trade> = {}): Trade {
  return { id, date: `2026-12-14T${time}:00Z`, pnl, riskAmount: null, riskIsEstimated: false, ...extra } as Trade;
}
const account = (rules: object = {}) => ({ initialBalance: 10_000, rules }) as unknown as Account;
const kinds = (trades: Trade[], rules: object = {}, id = "b") =>
  detectAutoMistakes(trades, account(rules), "UTC").byTrade.get(id) ?? [];

describe("detectAutoMistakes", () => {
  it("afterLimit: hit at the limit, near miss, no limit, shared timestamp", () => {
    const at = (loss: number) => [trade("a", "09:00", loss), trade("b", "11:00", 10)];
    expect(kinds(at(-500), { maxDailyLoss: 500 })).toContain("afterLimit");
    expect(kinds(at(-500), { maxDailyLoss: 5, maxDailyLossType: "%" })).toContain("afterLimit");
    expect(kinds(at(-499.99), { maxDailyLoss: 500 })).not.toContain("afterLimit");
    expect(kinds(at(-500))).not.toContain("afterLimit");
    const same = [trade("a", "09:00", -600), trade("c", "09:00", 200), trade("b", "11:00", 10)];
    expect(kinds(same, { maxDailyLoss: 500 })).not.toContain("afterLimit");
    expect(kinds(same, { maxDailyLoss: 500 }, "c")).not.toContain("afterLimit");
  });

  it("afterLimit: stays for the rest of the day after a win brings the total back", () => {
    const day = [trade("a", "09:00", -500), trade("w", "10:00", 900), trade("b", "11:00", 10)];
    expect(kinds(day, { maxDailyLoss: 500 }, "w")).toContain("afterLimit");
    expect(kinds(day, { maxDailyLoss: 500 })).toContain("afterLimit");
  });

  it("overMaxTrades: trade N+1 only", () => {
    const day = [trade("a", "09:00", 1), trade("b", "10:00", 1)];
    expect(kinds(day, { maxTradesPerDay: 1 })).toEqual(["overMaxTrades"]);
    expect(kinds(day, { maxTradesPerDay: 2 })).toEqual([]);
    expect(kinds(day)).toEqual([]);
  });

  it("quickReentry: 5 minutes yes, 6 no, win no, same timestamp no", () => {
    const pair = (time: string, pnl = -10) => [trade("a", "09:00", pnl), trade("b", time, 1)];
    expect(kinds(pair("09:05"))).toEqual(["quickReentry"]);
    expect(kinds(pair("09:06"))).toEqual([]);
    expect(kinds(pair("09:01", 10))).toEqual([]);
    expect(kinds(pair("09:00"))).toEqual([]);
  });

  it("riskUp: above 1.2x after a loss; skips equal, missing and estimated risk", () => {
    const pair = (risk: number | null, extra: Partial<Trade> = {}, prevPnl = -10) => [
      trade("a", "09:00", prevPnl, { riskAmount: 100 }),
      trade("b", "10:00", 1, { riskAmount: risk, ...extra }),
    ];
    expect(kinds(pair(121))).toEqual(["riskUp"]);
    expect(kinds(pair(120))).toEqual([]);
    expect(kinds(pair(null))).toEqual([]);
    expect(kinds(pair(200, { riskIsEstimated: true }))).toEqual([]);
    expect(kinds(pair(200, {}, 10))).toEqual([]);
  });

  it("bigLoss: beyond -1.2R only, cost is the part past 1R", () => {
    const one = (pnl: number, risk: number | null = 100) => [trade("b", "09:00", pnl, { riskAmount: risk })];
    expect(kinds(one(-150))).toEqual(["bigLoss"]);
    expect(kinds(one(-120))).toEqual([]);
    expect(kinds(one(-500, null))).toEqual([]);
    expect(detectAutoMistakes(one(-150), account(), "UTC").summary.kinds[0].cost).toBe(50);
  });

  it("counts a trade with two kinds once in the total; a winning kind costs 0", () => {
    const day = [trade("a", "09:00", -10), trade("b", "09:01", 40)];
    const { summary } = detectAutoMistakes(day, account({ maxTradesPerDay: 1 }), "UTC");
    expect(summary.kinds).toHaveLength(2);
    expect(summary.kinds.every((k) => k.cost === 0 && k.netPnl === 40)).toBe(true);
    expect(summary.total).toEqual({ count: 1, netPnl: 40 });
  });

  it("keeps one trading day across midnight with a custom reset time", () => {
    const trades = [
      { ...trade("a", "23:59", -10), date: "2026-12-14T23:59:00Z" },
      { ...trade("b", "00:02", 10), date: "2026-12-15T00:02:00Z" },
    ];
    expect(kinds(trades, { resetTime: "17:00" })).toEqual(["quickReentry"]);
    expect(kinds(trades)).toEqual([]);
  });

  it("filtering after detection keeps the order within the day", () => {
    const day = [trade("a", "09:00", 1), trade("b", "10:00", -5)];
    const { byTrade } = detectAutoMistakes(day, account({ maxTradesPerDay: 1 }), "UTC");
    expect(summarizeAutoMistakes([day[1]], byTrade).kinds[0]).toMatchObject({ kind: "overMaxTrades", count: 1, cost: 5 });
  });
});
