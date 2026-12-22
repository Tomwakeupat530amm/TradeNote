import { describe, it, expect } from "vitest";
import { BULENOX_SCALING, contractLimit, getFirmTemplate, type FirmTemplateId } from "@/lib/firmTemplates";
import { buildFullBackupPayload } from "@/lib/backupExport";
import { PRESETS } from "@/app/[locale]/simulator/useOptimizer";

const rulesOf = (id: FirmTemplateId) => getFirmTemplate(id)!.rules;

describe("template numbers match the official tables", () => {
  it.each([
    // vest-account-tiers.md: 6% column (evaluation) and Instant table (4%)
    ["vest_1step_5k", 5000, 300],
    ["vest_1step_10k", 10000, 600],
    ["vest_1step_25k", 25000, 1500],
    ["vest_instant_5k", 5000, 200],
    ["vest_instant_25k", 25000, 1000],
    // bulenox-help-2026-12-22.txt: Master, Fast Track and Momentum drawdown tables
    ["bulenox_opt1_50k", 50000, 2500],
    ["bulenox_opt2_50k", 50000, 2500],
    ["bulenox_master_opt1_50k", 50000, 2500],
    ["bulenox_master_opt2_50k", 50000, 2500],
    ["bulenox_fasttrack_opt1_50k", 50000, 2000],
    ["bulenox_momentum_opt1_50k", 50000, 2000],
  ] as const)("%s", (id, balance, drawdown) => {
    expect(getFirmTemplate(id)!.initialBalance).toBe(balance);
    expect(rulesOf(id).trailingMaxDrawdown).toBe(drawdown);
  });

  it("locks and applies consistency on Master-level Bulenox accounts only", () => {
    // bulenox-help-2026-12-22.txt: Master Trading Rules, Withdrawal Rules, Fast Track and Momentum consistency
    for (const [id, consistency] of [
      ["bulenox_master_opt1_50k", 40],
      ["bulenox_master_opt2_50k", 40],
      ["bulenox_fasttrack_opt1_50k", 20],
      ["bulenox_momentum_opt1_50k", 35],
    ] as const) {
      expect(rulesOf(id)).toMatchObject({ trailingLockMode: "starting_balance_plus", trailingLockOffset: 100, consistencyPercent: consistency });
    }
    expect(rulesOf("bulenox_master_opt2_50k").maxDailyLoss).toBe(1100);
    expect(rulesOf("bulenox_master_opt2_50k").scaling).toEqual(BULENOX_SCALING[50000]);
    expect(rulesOf("bulenox_opt2_50k").scaling).toEqual(BULENOX_SCALING[50000]);
    // The simulator still models the Master payout consistency rule for the Qualification templates.
    expect(PRESETS.bulenox_opt1_50k.payoutRule?.consistency).toMatchObject({ fc: 40, ps: 1500 });
  });
});

describe("contractLimit ($50K Option 2)", () => {
  it.each([
    [-800, 2, { max: 4, need: 2301 }],
    [1500, 2, { max: 4, need: 1 }],
    [1501, 4, { max: 7, need: 2500 }],
    [4000, 4, { max: 7, need: 1 }],
    [4001, 7, null],
  ])("profit %d", (profit, max, next) => {
    expect(contractLimit(rulesOf("bulenox_opt2_50k").scaling, profit)).toEqual({ max, next });
  });

  it("is off without a scaling table", () => {
    expect(contractLimit(rulesOf("bulenox_opt1_50k").scaling, 5000)).toBeNull();
    expect(contractLimit([], 5000)).toBeNull();
  });
});

describe("scaling survives backup export and reload", () => {
  it("keeps the tiers", () => {
    const account = { id: "a", name: "B", type: "Bulenox - Funded", initialBalance: 50000, rules: rulesOf("bulenox_master_opt2_50k") };
    const payload = buildFullBackupPayload({ accounts: [account], trades: [], payouts: [], preferences: null } as never);
    expect(JSON.parse(JSON.stringify(payload)).accounts[0].rules.scaling).toEqual(BULENOX_SCALING[50000]);
  });
});
