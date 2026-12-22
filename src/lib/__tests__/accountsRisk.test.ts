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
});
