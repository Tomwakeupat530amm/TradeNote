import { describe, it, expect } from "vitest";
import { computePropRiskSnapshot, type PropRiskTrade } from "@/lib/propRisk";
import type { Account, BrokerMatch, DrawdownMode } from "@/store/useAccountStore";

const AT = "2026-03-10T12:00:00Z";
const trade = (pnl: number, date: string): PropRiskTrade => ({ accountId: "a", pnl, date });
const BEFORE = [trade(200, "2026-03-09T15:00:00Z")];

function account(brokerMatch?: BrokerMatch, drawdownMode: DrawdownMode = "Intraday"): Account {
  return {
    id: "a",
    name: "50K",
    type: "Bulenox - Funded",
    initialBalance: 50_000,
    rules: { trailingMaxDrawdown: 2500, drawdownMode, ...(brokerMatch ? { brokerMatch } : {}) },
  };
}

const snap = (acc: Account, trades: PropRiskTrade[] = BEFORE, payout?: number) =>
  computePropRiskSnapshot(trades, acc, {
    tz: "UTC",
    now: new Date("2026-03-20T00:00:00Z"),
    payouts: payout ? [{ id: "p", accountId: "a", amount: payout, date: "2026-03-12T00:00:00Z" }] : [],
  });

const MATCH: BrokerMatch = { at: AT, balance: 50_200, threshold: 49_000 };

describe("broker match", () => {
  it("shows the broker's room without counting earlier trades twice", () => {
    expect(snap(account())).toMatchObject({ currentBalance: 50_200, bufferRemaining: 2500 });
    expect(snap(account(MATCH))).toMatchObject({ currentBalance: 50_200, breachLevel: 49_000, bufferRemaining: 1200 });
  });

  it("moves with later trades and never drops below the matched threshold", () => {
    const later = [...BEFORE, trade(300, "2026-03-11T15:00:00Z")];
    expect(snap(account(MATCH), later)).toMatchObject({ currentBalance: 50_500, breachLevel: 49_000 });
    const big = [...BEFORE, trade(2000, "2026-03-11T15:00:00Z")];
    expect(snap(account(MATCH), big).breachLevel).toBe(49_700);
  });

  it("changes nothing when the computed threshold is higher", () => {
    expect(snap(account({ ...MATCH, threshold: 47_000 })).breachLevel).toBe(47_700);
  });

  it("starts the trail from the matched balance for an account older than the app", () => {
    for (const mode of ["Intraday", "End of Day"] as const) {
      expect(snap(account({ at: AT, balance: 52_000 }, mode), []).breachLevel).toBe(49_500);
    }
  });

  it("subtracts a payout made after the match", () => {
    expect(snap(account(MATCH), BEFORE, 500)).toMatchObject({ currentBalance: 49_700, bufferRemaining: 700 });
  });

  it("applies a threshold alone", () => {
    expect(snap(account({ at: AT, threshold: 49_000 })).bufferRemaining).toBe(1200);
  });

  it("ignores the threshold on a Static account", () => {
    expect(snap(account(MATCH, "Static"))).toMatchObject({ currentBalance: 50_200, breachLevel: 47_500 });
  });

  it("reports the peak that implies the matched threshold, until the computed one wins", () => {
    expect(snap(account(MATCH))).toMatchObject({ highWaterMark: 51_500, breachLevel: 49_000 });
    const big = [...BEFORE, trade(2000, "2026-03-11T15:00:00Z")];
    expect(snap(account(MATCH), big)).toMatchObject({ highWaterMark: 52_200, breachLevel: 49_700 });
  });

  it("caps the matched peak at the trailing lock floor", () => {
    const acc = account({ ...MATCH, threshold: 50_300 });
    acc.rules.trailingLockMode = "starting_balance_plus";
    expect(snap(acc)).toMatchObject({ breachLevel: 50_300, highWaterMark: 52_600, isTrailingLocked: true });
  });

  it("does not let history dated before a typed threshold raise the peak", () => {
    const imported = [trade(2600, "2026-03-03T15:00:00Z")];
    for (const mode of ["Intraday", "End of Day"] as const) {
      const acc = account({ at: AT, balance: 48_000, threshold: 47_500 }, mode);
      acc.rules.trailingLockMode = "starting_balance_plus";
      expect(snap(acc, imported)).toMatchObject({ breachLevel: 47_500, bufferRemaining: 500 });
    }
  });
});
