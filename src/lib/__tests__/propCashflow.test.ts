import { describe, it, expect } from "vitest";
import { computePortfolioCashflow, sumPayoutsByAccount } from "@/lib/propCashflow";
import type { Account } from "@/store/useAccountStore";
import type { AccountPayout } from "@/store/usePayoutStore";

function makeAccount(overrides: Partial<Account> = {}): Account {
  return {
    id: "acc-1",
    name: "Account 1",
    type: "Topstep - Challenge",
    initialBalance: 50000,
    rules: { trailingMaxDrawdown: 2000 },
    ...overrides,
  };
}

function makePayout(overrides: Partial<AccountPayout> = {}): AccountPayout {
  return {
    id: "p-1",
    accountId: "acc-1",
    amount: 1000,
    date: "2026-12-10T12:00:00Z",
    ...overrides,
  };
}

describe("computePortfolioCashflow", () => {
  it("returns zeros and null roiPercent for empty accounts and payouts", () => {
    expect(computePortfolioCashflow([], [])).toEqual({
      totalSpent: 0,
      totalPayouts: 0,
      netCashflow: 0,
      roiPercent: null,
      accountsWithCostCount: 0,
    });
  });

  it("includes ALL accounts (funded, challenge, breached/inactive) and multi-account payouts", () => {
    const accounts: Account[] = [
      makeAccount({ id: "funded-1", name: "Topstep Funded", type: "Topstep - Funded", purchaseCost: 200 }),
      makeAccount({ id: "blown-1", name: "Blown Eval #1 (Breached)", type: "Apex - Challenge", purchaseCost: 150 }),
      makeAccount({ id: "blown-2", name: "Reset Eval #2 (Inactive)", type: "Vest - Challenge", purchaseCost: 150 }),
      makeAccount({ id: "personal-1", name: "Personal", type: "Binance - Personal", purchaseCost: 0 }),
    ];
    const payouts: AccountPayout[] = [
      makePayout({ id: "p1", accountId: "funded-1", amount: 1200 }),
      makePayout({ id: "p2", accountId: "funded-1", amount: 300 }),
      makePayout({ id: "p3", accountId: "blown-1", amount: 500 }),
    ];

    const summary = computePortfolioCashflow(accounts, payouts);
    // Spent: 200 + 150 + 150 + 0 = 500
    // Payouts: 1200 + 300 + 500 = 2000
    // Net: +1500, ROI: (1500 / 500) * 100 = 300%
    expect(summary).toEqual({
      totalSpent: 500,
      totalPayouts: 2000,
      netCashflow: 1500,
      roiPercent: 300,
      accountsWithCostCount: 3,
    });
  });

  it("returns negative netCashflow and negative roiPercent when eval costs exceed payouts", () => {
    const accounts: Account[] = [
      makeAccount({ id: "a1", purchaseCost: 400 }),
      makeAccount({ id: "a2", purchaseCost: 600 }),
    ];
    const payouts: AccountPayout[] = [makePayout({ id: "p1", accountId: "a1", amount: 250 })];

    const summary = computePortfolioCashflow(accounts, payouts);
    expect(summary).toEqual({
      totalSpent: 1000,
      totalPayouts: 250,
      netCashflow: -750,
      roiPercent: -75,
      accountsWithCostCount: 2,
    });
  });

  it("returns roiPercent = null when totalSpent === 0 even if payouts > 0", () => {
    const accounts: Account[] = [makeAccount({ id: "a1", purchaseCost: 0 })];
    const payouts: AccountPayout[] = [makePayout({ id: "p1", accountId: "a1", amount: 900 })];

    const summary = computePortfolioCashflow(accounts, payouts);
    expect(summary).toEqual({
      totalSpent: 0,
      totalPayouts: 900,
      netCashflow: 900,
      roiPercent: null,
      accountsWithCostCount: 0,
    });
  });

  it("safely clamps missing, negative, or non-finite values to 0", () => {
    const accounts: Account[] = [
      makeAccount({ id: "a1", purchaseCost: undefined }),
      makeAccount({ id: "a2", purchaseCost: -100 }),
      makeAccount({ id: "a3", purchaseCost: Number.NaN }),
      makeAccount({ id: "a4", purchaseCost: 49.55 }),
    ];
    const payouts: AccountPayout[] = [
      makePayout({ id: "p1", accountId: "a4", amount: -50 }),
      makePayout({ id: "p2", accountId: "a4", amount: Number.NaN }),
      makePayout({ id: "p3", accountId: "a4", amount: 149.55 }),
    ];

    const summary = computePortfolioCashflow(accounts, payouts);
    expect(summary.totalSpent).toBe(49.55);
    expect(summary.totalPayouts).toBe(149.55);
    expect(summary.netCashflow).toBe(100);
    expect(summary.accountsWithCostCount).toBe(1);
    expect(summary.roiPercent).toBeCloseTo((100 / 49.55) * 100, 5);
  });

  it("always includes archived accounts (rules.archived = true) in totalSpent, totalPayouts, netCashflow, and ROI", () => {
    const accounts: Account[] = [
      makeAccount({
        id: "active-1",
        name: "Active Vest $5K",
        purchaseCost: 49,
        rules: { trailingMaxDrawdown: 500, archived: false },
      }),
      makeAccount({
        id: "archived-blown",
        name: "Blown Eval (Archived)",
        purchaseCost: 151,
        rules: { trailingMaxDrawdown: 2000, archived: true },
      }),
    ];
    const payouts: AccountPayout[] = [
      makePayout({ id: "p-active", accountId: "active-1", amount: 500 }),
      makePayout({ id: "p-archived", accountId: "archived-blown", amount: 300 }),
    ];

    const summary = computePortfolioCashflow(accounts, payouts);
    // Spent: 49 + 151 = 200; Payouts: 500 + 300 = 800; Net: +600; ROI: +300%
    expect(summary).toEqual({
      totalSpent: 200,
      totalPayouts: 800,
      netCashflow: 600,
      roiPercent: 300,
      accountsWithCostCount: 2,
    });
  });
});

describe("computePortfolioCashflow profit split", () => {
  const received = (rules: Partial<Account["rules"]>) =>
    computePortfolioCashflow([makeAccount({ rules: { trailingMaxDrawdown: 2000, ...rules } })], [makePayout({ amount: 1000 })]).totalPayouts;

  it("counts the trader's share when the split is known", () => {
    expect(received({ payoutProgram: "vest_funded", profitSplit: 80 })).toBe(800);
    expect(received({ payoutProgram: "bulenox_master" })).toBe(900);
  });

  it("keeps the recorded amount when the split is unknown", () => {
    expect(received({ payoutProgram: "vest_funded" })).toBe(1000);
  });
});

describe("sumPayoutsByAccount", () => {
  it("groups positive payout totals by accountId", () => {
    const payouts: AccountPayout[] = [
      makePayout({ id: "p1", accountId: "a1", amount: 500 }),
      makePayout({ id: "p2", accountId: "a1", amount: 250.25 }),
      makePayout({ id: "p3", accountId: "a2", amount: 1000 }),
      makePayout({ id: "p4", accountId: "a2", amount: -10 }),
    ];
    expect(sumPayoutsByAccount([], payouts)).toEqual({
      a1: 750.25,
      a2: 1000,
    });
  });

  it("returns the trader's share per account across multiple payouts", () => {
    const rules = { trailingMaxDrawdown: 2000 };
    const accounts = [
      makeAccount({ id: "vest", rules: { ...rules, payoutProgram: "vest_funded", profitSplit: 80 } }),
      makeAccount({ id: "bulenox", rules: { ...rules, payoutProgram: "bulenox_master" } }),
      makeAccount({ id: "unknown", rules }),
    ];
    const payouts = ["vest", "bulenox", "unknown"].flatMap((accountId) => [
      makePayout({ id: `${accountId}-1`, accountId, amount: 1000 }),
      makePayout({ id: `${accountId}-2`, accountId, amount: 250.5 }),
    ]);
    const map = sumPayoutsByAccount(accounts, payouts);
    expect(map).toEqual({ vest: 1000.4, bulenox: 1125.45, unknown: 1250.5 });
  });
});
