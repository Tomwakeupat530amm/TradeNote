import { describe, it, expect, vi } from "vitest";
import { buildBulenoxResetAccount, canResetAccount } from "@/lib/bulenoxReset";
import { computePortfolioCashflow } from "@/lib/propCashflow";
import type { Account } from "@/store/useAccountStore";

vi.mock("@/lib/supabase", () => ({ supabase: {} }));

const old: Account = {
  id: "old",
  name: "Bulenox 50K",
  type: "Bulenox - Challenge",
  initialBalance: 50000,
  purchaseCost: 50,
  rules: {
    trailingMaxDrawdown: 2500,
    defaultRiskValue: 5,
    dailyProfitTarget: 500,
    dailyProfitTargetType: "$",
    quickAssets: ["MNQ"],
    brokerMatch: { at: "2026-12-01T00:00:00Z", balance: 48000 },
  },
};

describe("canResetAccount", () => {
  it("allows only non-archived Bulenox accounts", () => {
    expect(canResetAccount(old)).toBe(true);
    expect(canResetAccount({ ...old, type: "Topstep - Challenge" })).toBe(false);
    expect(canResetAccount({ ...old, rules: { ...old.rules, archived: true } })).toBe(false);
  });
});

describe("buildBulenoxResetAccount", () => {
  it("copies rules and balance, drops brokerMatch, costs the fee", () => {
    const next = buildBulenoxResetAccount(old, [old.name], 78);
    expect(next).toEqual({
      name: "Bulenox 50K #2",
      type: old.type,
      initialBalance: 50000,
      purchaseCost: 78,
      rules: { trailingMaxDrawdown: 2500, defaultRiskValue: 5, dailyProfitTarget: 500, dailyProfitTargetType: "$", quickAssets: ["MNQ"] },
    });
    expect(next.rules.quickAssets).not.toBe(old.rules.quickAssets);
    expect(old.rules.brokerMatch).toBeDefined();
  });

  it("counts up from a numbered account, even if the first name is gone", () => {
    const second = { ...old, name: "Bulenox 50K #2" };
    expect(buildBulenoxResetAccount(second, ["Bulenox 50K", second.name], 78).name).toBe("Bulenox 50K #3");
    expect(buildBulenoxResetAccount(second, [second.name], 78).name).toBe("Bulenox 50K #3");
  });

  it("adds the fee to total cost and keeps the old cost and payouts", () => {
    const archived = { ...old, rules: { ...old.rules, archived: true } };
    const next = { id: "new", ...buildBulenoxResetAccount(old, [old.name], 78) };
    const payouts = [{ id: "p", accountId: "old", amount: 1000, date: "2026-12-10T00:00:00Z" }];
    const summary = computePortfolioCashflow([archived, next], payouts);
    expect(summary.totalSpent).toBe(128);
    expect(summary.totalPayouts).toBe(computePortfolioCashflow([old], payouts).totalPayouts);
  });
});
