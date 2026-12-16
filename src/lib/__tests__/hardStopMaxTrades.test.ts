import { describe, it, expect } from "vitest";
import { evaluateHardStop, assertMutationAllowed, type HardStopAccount, type HardStopTrade } from "@/lib/hardStop";

const NOW = new Date("2026-12-16T15:00:00.000Z");

function makeAccount(rules: HardStopAccount["rules"] = {}): HardStopAccount {
  return {
    id: "acc-1",
    initialBalance: 25000,
    rules: {
      trailingMaxDrawdown: 2000,
      maxDailyLoss: 500,
      maxDailyLossType: "$",
      enableHardStop: true,
      ...rules,
    },
  };
}

function makeTrades(dates: string[], pnl = 50): HardStopTrade[] {
  return dates.map((date, idx) => ({
    id: `t-${idx}`,
    accountId: "acc-1",
    pnl,
    date,
  }));
}

describe("hardStop maxTradesPerDay (soft warning, never locks)", () => {
  it("counts only today's trades for the account and sets tradeCountExceeded when count >= maxTradesPerDay", () => {
    const account = makeAccount({ maxTradesPerDay: 3 });
    const trades = [
      ...makeTrades([
        "2026-12-15T20:00:00.000Z", // yesterday UTC
        "2026-12-16T09:00:00.000Z",
        "2026-12-16T11:00:00.000Z",
      ]),
      { id: "other-acc", accountId: "acc-2", pnl: 50, date: "2026-12-16T12:00:00.000Z" },
    ];

    const ev2 = evaluateHardStop({ trades, account, now: NOW, tz: "UTC" });
    expect(ev2.tradesTodayCount).toBe(2);
    expect(ev2.maxTradesPerDay).toBe(3);
    expect(ev2.tradeCountExceeded).toBe(false);
    expect(ev2.locked).toBe(false);

    const ev3 = evaluateHardStop({
      trades: [...trades, { id: "t-3", accountId: "acc-1", pnl: 50, date: "2026-12-16T13:00:00.000Z" }],
      account,
      now: NOW,
      tz: "UTC",
    });
    expect(ev3.tradesTodayCount).toBe(3);
    expect(ev3.maxTradesPerDay).toBe(3);
    expect(ev3.tradeCountExceeded).toBe(true);
    // CRITICAL owner decision: reaching maxTradesPerDay warns prominently but NEVER locks or blocks saves!
    expect(ev3.locked).toBe(false);
    expect(ev3.status).toBe("ok");
  });

  it("assertMutationAllowed still allows adding a trade when tradeCountExceeded is true (soft cap only)", () => {
    const account = makeAccount({ maxTradesPerDay: 2, enableHardStop: true });
    const trades = makeTrades([
      "2026-12-16T09:00:00.000Z",
      "2026-12-16T10:00:00.000Z",
    ], 100);

    const decision = assertMutationAllowed({
      op: "add",
      accountId: "acc-1",
      account,
      trades,
      now: NOW,
      tz: "UTC",
      after: { accountId: "acc-1", pnl: 50, date: NOW.toISOString() },
    });
    expect(decision.allowed).toBe(true);
    expect(decision.evaluation.tradeCountExceeded).toBe(true);
    expect(decision.evaluation.locked).toBe(false);
  });

  it("respects per-account resetTime / resetTz when counting today's trades", () => {
    // Vest reset: 20:00 America/New_York
    // 2026-12-16T15:00Z = 10:00 EST on Dec 16 -> trading day is 2026-12-16 (started Dec 15 20:00 EST = Dec 16 01:00Z).
    const account = makeAccount({ maxTradesPerDay: 2, resetTime: "20:00", resetTz: "America/New_York" });
    const trades = makeTrades([
      "2026-12-16T00:30:00.000Z", // 19:30 EST Dec 15 -> previous trading day (2026-12-15)
      "2026-12-16T01:30:00.000Z", // 20:30 EST Dec 15 -> current trading day (2026-12-16)
      "2026-12-16T14:00:00.000Z", // 09:00 EST Dec 16 -> current trading day (2026-12-16)
    ]);

    const ev = evaluateHardStop({ trades, account, now: NOW, tz: "UTC" });
    expect(ev.tradesTodayCount).toBe(2);
    expect(ev.tradeCountExceeded).toBe(true);
    expect(ev.locked).toBe(false);
  });

  it("returns maxTradesPerDay=null and tradeCountExceeded=false when unset or invalid", () => {
    const trades = makeTrades([
      "2026-12-16T09:00:00.000Z",
      "2026-12-16T10:00:00.000Z",
      "2026-12-16T11:00:00.000Z",
    ]);
    for (const maxTradesPerDay of [undefined, 0, -5, Number.NaN]) {
      const ev = evaluateHardStop({ trades, account: makeAccount({ maxTradesPerDay }), now: NOW, tz: "UTC" });
      expect(ev.tradesTodayCount).toBe(3);
      expect(ev.maxTradesPerDay).toBeNull();
      expect(ev.tradeCountExceeded).toBe(false);
    }
  });
});
