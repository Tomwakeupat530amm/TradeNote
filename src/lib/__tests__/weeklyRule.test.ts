import { describe, expect, it } from "vitest";
import { detectAutoMistakes } from "@/lib/autoMistakes";
import { pickWeeklyRule } from "@/lib/weeklyRule";
import type { Account } from "@/store/useAccountStore";
import type { Trade } from "@/store/useTradeStore";

// 2026-12-23 is a Wednesday: this week starts 12-21, the window starts 11-23.
const NOW = new Date("2026-12-23T12:00:00Z");
let n = 0;
const trade = (date: string, pnl: number, riskAmount: number | null = null) =>
  ({ id: `t${n++}`, date: `${date}:00Z`, pnl, riskAmount, riskIsEstimated: false }) as Trade;
const account = (rules: object = {}) => ({ initialBalance: 10_000, rules }) as unknown as Account;
const pick = (trades: Trade[], rules: object = {}) =>
  pickWeeklyRule(trades, detectAutoMistakes(trades, account(rules), "UTC").byTrade, account(rules), "UTC", NOW);
/** Loss then a re-entry one minute later that loses `loss`. */
const revenge = (day: string, loss: number) => [trade(`${day}T09:00`, -1), trade(`${day}T09:01`, -loss)];
const bigLoss = (day: string, extra: number) => trade(`${day}T15:00`, -(100 + extra), 100);

describe("pickWeeklyRule", () => {
  it("nothing without a qualifying mistake", () => {
    expect(pick([])).toBeNull();
    expect(pick([trade("2026-12-14T09:00", 50)])).toBeNull();
    // twice, but it made money
    expect(pick([...revenge("2026-12-14", -20), ...revenge("2026-12-15", -20)])).toBeNull();
  });

  it("a single occurrence does not qualify", () => {
    expect(pick(revenge("2026-12-14", 500))).toBeNull();
  });

  it("takes the highest cost; ties follow AUTO_MISTAKE_KINDS order", () => {
    const quick = [...revenge("2026-12-14", 50), ...revenge("2026-12-15", 50)];
    const big = [bigLoss("2026-12-16", 50), bigLoss("2026-12-17", 50)];
    expect(pick([...quick, ...big])).toEqual({ kind: "quickReentry", cost: 100, violations: 0 });
    expect(pick([...quick, ...big, bigLoss("2026-12-18", 50)])?.kind).toBe("bigLoss");
  });

  it("this week never changes the rule but counts as violations", () => {
    const past = [...revenge("2026-12-14", 50), ...revenge("2026-12-15", 50)];
    const week = [...revenge("2026-12-21", 1), bigLoss("2026-12-22", 900), bigLoss("2026-12-23", 900)];
    expect(pick([...past, ...week])).toEqual({ kind: "quickReentry", cost: 100, violations: 1 });
    expect(pick(week)).toBeNull();
  });

  it("window is the 28 days before this Monday", () => {
    expect(pick([...revenge("2026-11-23", 50), ...revenge("2026-11-24", 50)])?.cost).toBe(100);
    expect(pick([...revenge("2026-11-22", 50), ...revenge("2026-11-24", 50)])).toBeNull();
  });

  it("week boundary follows a custom reset time", () => {
    const rules = { resetTime: "17:00" };
    const past = [...revenge("2026-12-14", 50), ...revenge("2026-12-15", 50)];
    // Sunday 09:00 is Sunday (last week); Sunday 18:00 opens Monday's session (this week).
    expect(pick([...past, ...revenge("2026-12-20", 50)], rules)).toMatchObject({ cost: 150, violations: 0 });
    const late = [trade("2026-12-20T18:00", -1), trade("2026-12-20T18:01", -50)];
    expect(pick([...past, ...late], rules)).toMatchObject({ cost: 100, violations: 1 });
  });

  it("overMaxTrades never appears without a limit", () => {
    const day = (d: string) => [trade(`${d}T09:00`, -10), trade(`${d}T11:00`, -10)];
    const trades = [...day("2026-12-14"), ...day("2026-12-15")];
    expect(pick(trades)).toBeNull();
    expect(pick(trades, { maxTradesPerDay: 1 })).toMatchObject({ kind: "overMaxTrades", cost: 20 });
  });
});
