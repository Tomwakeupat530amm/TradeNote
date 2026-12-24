import { describe, it, expect } from "vitest";
import type { Account, AccountRules } from "@/store/useAccountStore";
import { buildAccountsRisk, eligibleRiskAccounts } from "@/lib/accountsRisk";
import { evaluateHardStop } from "@/lib/hardStop";
import { computePropRiskSnapshot } from "@/lib/propRisk";

const NOW = new Date("2026-03-11T12:00:00Z");

const acc = (id: string, rules: Partial<AccountRules>, name = id): Account => ({
  id,
  name,
  type: "Apex",
  initialBalance: 50_000,
  rules: { trailingMaxDrawdown: 0, ...rules },
});
const trade = (accountId: string, pnl: number, date = "2026-03-11T10:00:00Z") => ({ accountId, pnl, date });
const build = (accounts: Account[], trades: ReturnType<typeof trade>[] = []) =>
  buildAccountsRisk({ accounts, trades, payouts: [], tz: "UTC", now: NOW });

describe("eligibleRiskAccounts", () => {
  it("drops archived accounts and accounts without a limit", () => {
    const list = [
      acc("daily", { maxDailyLoss: 500 }),
      acc("dd", { trailingMaxDrawdown: 2000 }),
      acc("none", {}),
      acc("old", { maxDailyLoss: 500, archived: true }),
    ];
    expect(eligibleRiskAccounts(list).map((a) => a.id)).toEqual(["daily", "dd"]);
  });
});

describe("buildAccountsRisk", () => {
  it("sorts by the smaller ratio, ignores a missing limit, ties by name", () => {
    const rows = build(
      [
        acc("b", { maxDailyLoss: 500 }),
        acc("a", { trailingMaxDrawdown: 2000 }),
        acc("daily-only", { maxDailyLoss: 500 }),
        acc("both", { maxDailyLoss: 500, trailingMaxDrawdown: 2000 }),
      ],
      [trade("daily-only", -300), trade("both", -100)],
    );
    // daily-only 0.4, both min(0.8, 0.95), a and b untouched = 1
    expect(rows.map((r) => r.id)).toEqual(["daily-only", "both", "a", "b"]);
    expect(rows[0].drawdown).toBeNull();
    expect(rows[2].daily).toBeNull();
  });

  it("matches evaluateHardStop and computePropRiskSnapshot for the same account", () => {
    const account = acc("x", { maxDailyLoss: 500, trailingMaxDrawdown: 2000, drawdownMode: "End of Day" });
    const trades = [trade("x", 700, "2026-03-09T10:00:00Z"), trade("x", -200)];
    const [row] = build([account], trades);
    const stop = evaluateHardStop({ trades, account, tz: "UTC", prefsLoaded: true, now: NOW });
    const snapshot = computePropRiskSnapshot(trades, account, { tz: "UTC", now: NOW, payouts: [] });
    expect(row.daily?.left).toBe(500 - stop.lossToday);
    expect(row.drawdown?.left).toBe(snapshot.bufferRemaining);
    expect(row.todayPnl).toBe(-200);
  });

  it("warns at each account's threshold and reports a reached limit as 0 left", () => {
    const rows = build(
      [
        acc("hit", { maxDailyLoss: 500 }),
        acc("warn-default", { trailingMaxDrawdown: 1000 }),
        acc("warn-custom", { maxDailyLoss: 500, dailyLossAlertThreshold: 50 }),
        acc("ok", { trailingMaxDrawdown: 1000, drawdownAlertThreshold: 90 }),
      ],
      [trade("hit", -600), trade("warn-default", -800), trade("warn-custom", -250), trade("ok", -800)],
    );
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by.hit.daily).toMatchObject({ left: 0, state: "breach" });
    expect(by["warn-default"].drawdown?.state).toBe("warn");
    expect(by["warn-custom"].daily?.state).toBe("warn");
    expect(by.ok.drawdown?.state).toBe("ok");
  });

  it("exposes todayCount for current trading day only", () => {
    const account = acc("copy", { maxDailyLoss: 500 });
    const trades = [
      trade("copy", 100, "2026-03-10T10:00:00Z"),
      trade("copy", 150, "2026-03-11T09:00:00Z"),
      trade("copy", -50, "2026-03-11T11:00:00Z"),
    ];
    const [row] = build([account], trades);
    expect(row.todayCount).toBe(2);
    expect(build([account], [trade("copy", 100, "2026-03-10T10:00:00Z")])[0].todayCount).toBe(0);
  });

  it("computes payoutAvailable and suppresses it when historyIncomplete", () => {
    const master: Account = {
      id: "m",
      name: "Master 50K",
      type: "Bulenox - Funded",
      initialBalance: 50_000,
      rules: {
        payoutProgram: "bulenox_master",
        trailingMaxDrawdown: 2500,
        drawdownMode: "Intraday",
        trailingLockMode: "starting_balance_plus",
      },
    };
    const tenDays = Array.from({ length: 10 }, (_, i) =>
      trade("m", 360, `2026-03-${String(i + 1).padStart(2, "0")}T12:00:00Z`),
    );
    const [eligibleRow] = build([master], tenDays);
    expect(eligibleRow.payoutAvailable).toBe(1000);

    const matchedMaster: Account = {
      ...master,
      rules: { ...master.rules, brokerMatch: { at: "2026-03-05T00:00:00Z", balance: 53_600 } },
    };
    const [incompleteRow] = build([matchedMaster], tenDays);
    expect(incompleteRow.payoutAvailable).toBe(0);
  });

  it("tracks inactiveDays for Bulenox Master-tier accounts only, starting at 5 days", () => {
    const master: Account = {
      id: "m",
      name: "Master",
      type: "Bulenox - Funded",
      initialBalance: 50_000,
      rules: { payoutProgram: "bulenox_master", trailingMaxDrawdown: 2500 },
    };
    const qual: Account = {
      id: "q",
      name: "Qual",
      type: "Bulenox - Challenge",
      initialBalance: 50_000,
      rules: { payoutProgram: "bulenox_master", trailingMaxDrawdown: 2500 },
    };
    const vest: Account = {
      id: "v",
      name: "Vest",
      type: "Vest - Funded",
      initialBalance: 5_000,
      rules: { payoutProgram: "vest_funded", trailingMaxDrawdown: 200 },
    };
    // 5 days before NOW (2026-03-11) -> 2026-03-06
    const oldTrades = [
      trade("m", 100, "2026-03-06T12:00:00Z"),
      trade("q", 100, "2026-03-06T12:00:00Z"),
      trade("v", 100, "2026-03-06T12:00:00Z"),
    ];
    const byId = Object.fromEntries(build([master, qual, vest], oldTrades).map((r) => [r.id, r]));
    expect(byId.m.inactiveDays).toBe(5);
    expect(byId.q.inactiveDays).toBeNull();
    expect(byId.v.inactiveDays).toBeNull();

    // 4 days before NOW -> silent
    const [recent] = build([master], [trade("m", 100, "2026-03-07T12:00:00Z")]);
    expect(recent.inactiveDays).toBeNull();

    // Missing account.type (e.g. partial fixtures) does not throw
    const untyped = { ...master, id: "u", type: undefined as unknown as string };
    const [untypedRow] = build([untyped], [trade("u", 100, "2026-03-06T12:00:00Z")]);
    expect(untypedRow.inactiveDays).toBeNull();
    expect(untypedRow.payoutAvailable).toBe(0);
  });

  it("forwards now to computePropRiskSnapshot (EOD drawdown depends on whether today has closed)", () => {
    const eod = acc("eod", { trailingMaxDrawdown: 2000, drawdownMode: "End of Day" });
    const trades = [trade("eod", 500, "2026-03-11T10:00:00Z")];
    // Same day: EOD HWM stays at $50,000 -> buffer is $2,500
    const [sameDay] = buildAccountsRisk({
      accounts: [eod],
      trades,
      payouts: [],
      tz: "UTC",
      now: new Date("2026-03-11T15:00:00Z"),
    });
    // Next day: 2026-03-11 closed at $50,500 -> EOD HWM rises to $50,500 -> buffer is $2,000
    const [nextDay] = buildAccountsRisk({
      accounts: [eod],
      trades,
      payouts: [],
      tz: "UTC",
      now: new Date("2026-03-12T15:00:00Z"),
    });
    expect(sameDay.drawdown?.left).toBe(2500);
    expect(nextDay.drawdown?.left).toBe(2000);
  });
});

describe("dailyTargetReached", () => {
  it("is true only when today's PnL reaches a configured target ($ or %)", () => {
    const rows = build(
      [
        acc("hit", { maxDailyLoss: 500, dailyProfitTarget: 300 }),
        acc("pct", { maxDailyLoss: 500, dailyProfitTarget: 1, dailyProfitTargetType: "%" }),
        acc("unset", { maxDailyLoss: 500 }),
      ],
      [trade("hit", 300), trade("pct", 499), trade("unset", 900), trade("pct", 900, "2026-03-10T10:00:00Z")],
    );
    const by = Object.fromEntries(rows.map((r) => [r.id, r.dailyTargetReached]));
    expect(by).toEqual({ hit: true, pct: false, unset: false });
  });
});
