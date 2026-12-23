import { describe, it, expect } from "vitest";
import {
  computeConsistencyGuidance,
  computeResetCountdown,
  computeTargetProgress,
  isBulenoxAccount,
  minutesUntilBulenoxFlat,
} from "@/lib/dashboardMath";
import { computeConsistency, type PropRiskPayout, type PropRiskTrade } from "@/lib/propRisk";
import type { Account } from "@/store/useAccountStore";

const makeAccount = (overrides: Partial<Account> = {}): Account => ({
  id: "acc-1",
  name: "Topstep 50K",
  type: "Topstep - Challenge",
  initialBalance: 50_000,
  rules: {
    trailingMaxDrawdown: 2000,
    profitTarget: 3000,
    consistencyPercent: 40,
    defaultRiskType: "$",
    defaultRiskValue: 100,
  },
  ...overrides,
});

describe("computeConsistencyGuidance", () => {
  it("returns no_rule when account has no consistency rule or limit is out of (0, 100)", () => {
    const accNoRule = makeAccount({
      rules: { trailingMaxDrawdown: 2000, consistencyPercent: 0 },
    });
    const consistency = computeConsistency([], accNoRule, "UTC");
    const guidance = computeConsistencyGuidance(consistency, [], "UTC");
    expect(guidance.applicable).toBe(false);
    expect(guidance.status).toBe("no_rule");
    expect(guidance.safeTodayHeadroom).toBeNull();
    expect(guidance.profitNeededToClear).toBeNull();

    const acc100 = makeAccount({
      rules: { trailingMaxDrawdown: 2000, consistencyPercent: 100 },
    });
    const c100 = computeConsistency([], acc100, "UTC");
    const g100 = computeConsistencyGuidance(c100, [], "UTC");
    expect(g100.applicable).toBe(false);
    expect(g100.status).toBe("no_rule");
  });

  it("returns not_in_profit when total profit in window is <= 0", () => {
    const acc = makeAccount();
    const trades: PropRiskTrade[] = [
      { accountId: "acc-1", pnl: -300, date: "2026-03-10T10:00:00Z" },
      { accountId: "acc-1", pnl: 100, date: "2026-03-11T10:00:00Z" },
    ];
    const consistency = computeConsistency(trades, acc, "UTC");
    const guidance = computeConsistencyGuidance(
      consistency,
      trades,
      "UTC",
      undefined,
      new Date("2026-03-11T12:00:00Z"),
    );
    expect(guidance.applicable).toBe(true);
    expect(guidance.status).toBe("not_in_profit");
    expect(guidance.totalProfit).toBe(-200);
    expect(guidance.safeTodayHeadroom).toBeNull();
    expect(guidance.profitNeededToClear).toBeNull();
  });

  it("computes safeTodayHeadroom when not violated and no trades today yet", () => {
    const acc = makeAccount({
      rules: { trailingMaxDrawdown: 2000, consistencyPercent: 30 },
    });
    const trades: PropRiskTrade[] = [
      { accountId: "acc-1", pnl: 1000, date: "2026-03-07T10:00:00Z" },
      { accountId: "acc-1", pnl: 1000, date: "2026-03-08T10:00:00Z" },
      { accountId: "acc-1", pnl: 1000, date: "2026-03-09T10:00:00Z" },
      { accountId: "acc-1", pnl: 1000, date: "2026-03-10T10:00:00Z" },
    ];
    const consistency = computeConsistency(trades, acc, "UTC");
    const guidance = computeConsistencyGuidance(
      consistency,
      trades,
      "UTC",
      undefined,
      new Date("2026-03-11T12:00:00Z"),
    );
    expect(guidance.applicable).toBe(true);
    expect(guidance.status).toBe("safe");
    expect(guidance.totalProfit).toBe(4000);
    expect(guidance.todayProfit).toBe(0);
    // (0 + x) / (4000 + x) = 0.3 => x = 1200 / 0.7 = 1714.2857...
    expect(guidance.safeTodayHeadroom).toBeCloseTo(1200 / 0.7, 2);
    expect(guidance.profitNeededToClear).toBeNull();
  });

  it("subtracts existing todayProfit from safeTodayHeadroom", () => {
    const acc = makeAccount({
      rules: { trailingMaxDrawdown: 2000, consistencyPercent: 30 },
    });
    const trades: PropRiskTrade[] = [
      { accountId: "acc-1", pnl: 1000, date: "2026-03-07T10:00:00Z" },
      { accountId: "acc-1", pnl: 1000, date: "2026-03-08T10:00:00Z" },
      { accountId: "acc-1", pnl: 1000, date: "2026-03-09T10:00:00Z" },
      { accountId: "acc-1", pnl: 1000, date: "2026-03-10T10:00:00Z" },
      { accountId: "acc-1", pnl: 500, date: "2026-03-11T09:00:00Z" },
    ];
    const consistency = computeConsistency(trades, acc, "UTC");
    const guidance = computeConsistencyGuidance(
      consistency,
      trades,
      "UTC",
      undefined,
      new Date("2026-03-11T12:00:00Z"),
    );
    expect(guidance.status).toBe("safe");
    expect(guidance.todayProfit).toBe(500);
    // (500 + x) / (4500 + x) = 0.3 => x = (1350 - 500) / 0.7 = 850 / 0.7
    expect(guidance.safeTodayHeadroom).toBeCloseTo(850 / 0.7, 2);
  });

  it("handles negative todayProfit while net totalProfit is still positive", () => {
    const acc = makeAccount({
      rules: { trailingMaxDrawdown: 2000, consistencyPercent: 40 },
    });
    const trades: PropRiskTrade[] = [
      { accountId: "acc-1", pnl: 400, date: "2026-03-08T10:00:00Z" },
      { accountId: "acc-1", pnl: 400, date: "2026-03-09T10:00:00Z" },
      { accountId: "acc-1", pnl: 400, date: "2026-03-10T10:00:00Z" },
      { accountId: "acc-1", pnl: -200, date: "2026-03-11T09:00:00Z" },
    ];
    const consistency = computeConsistency(trades, acc, "UTC");
    const guidance = computeConsistencyGuidance(
      consistency,
      trades,
      "UTC",
      undefined,
      new Date("2026-03-11T12:00:00Z"),
    );
    expect(guidance.status).toBe("safe");
    expect(guidance.totalProfit).toBe(1000);
    expect(guidance.todayProfit).toBe(-200);
    // (-200 + x) / (1000 + x) = 0.40 => x = 600 / 0.60 = 1000
    expect(guidance.safeTodayHeadroom).toBeCloseTo(1000, 2);
  });

  it("computes profitNeededToClear when consistency rule is violated", () => {
    const acc = makeAccount({
      rules: { trailingMaxDrawdown: 2000, consistencyPercent: 40 },
    });
    const trades: PropRiskTrade[] = [
      { accountId: "acc-1", pnl: 1000, date: "2026-03-10T10:00:00Z" },
      { accountId: "acc-1", pnl: 500, date: "2026-03-11T10:00:00Z" },
    ];
    const consistency = computeConsistency(trades, acc, "UTC");
    expect(consistency.isViolated).toBe(true);
    const guidance = computeConsistencyGuidance(
      consistency,
      trades,
      "UTC",
      undefined,
      new Date("2026-03-11T12:00:00Z"),
    );
    expect(guidance.status).toBe("violated");
    // 1000 / 0.40 - 1500 = 2500 - 1500 = 1000
    expect(guidance.profitNeededToClear).toBeCloseTo(1000, 2);
    expect(guidance.safeTodayHeadroom).toBeNull();
  });

  it("respects consistencyResetOnPayout / sincePayoutDate by ignoring pre-payout trades", () => {
    const acc = makeAccount({
      rules: {
        trailingMaxDrawdown: 2000,
        consistencyPercent: 40,
        consistencyResetOnPayout: true,
      },
    });
    const payouts: PropRiskPayout[] = [
      { id: "p-1", accountId: "acc-1", amount: 2000, date: "2026-03-05T12:00:00Z" },
    ];
    const trades: PropRiskTrade[] = [
      // Pre-payout huge day (must be ignored)
      { accountId: "acc-1", pnl: 5000, date: "2026-03-02T10:00:00Z" },
      // Post-payout trades: 3 days of $300 = $900 total (33.3% <= 40% -> safe)
      { accountId: "acc-1", pnl: 300, date: "2026-03-08T10:00:00Z" },
      { accountId: "acc-1", pnl: 300, date: "2026-03-09T10:00:00Z" },
      { accountId: "acc-1", pnl: 300, date: "2026-03-10T10:00:00Z" },
    ];
    const consistency = computeConsistency(trades, acc, "UTC", undefined, payouts);
    expect(consistency.sincePayoutDate).toBe("2026-03-05T12:00:00Z");
    expect(consistency.isViolated).toBe(false);

    const guidance = computeConsistencyGuidance(
      consistency,
      trades,
      "UTC",
      undefined,
      new Date("2026-03-11T12:00:00Z"),
    );
    expect(guidance.status).toBe("safe");
    expect(guidance.totalProfit).toBe(900);
    // (0 + x) / (900 + x) = 0.40 => x = 360 / 0.60 = 600
    expect(guidance.safeTodayHeadroom).toBeCloseTo(600, 2);
  });
});

describe("computeResetCountdown", () => {
  it("computes remaining hours and minutes for UTC midnight reset", () => {
    const res = computeResetCountdown("UTC", null, new Date("2026-03-11T12:30:00Z"));
    expect(res.hours).toBe(11);
    expect(res.minutes).toBe(30);
    expect(res.resetLabel).toBe("00:00");
    expect(res.zone).toBe("UTC");
  });

  it("computes countdown for custom resetTime and resetTz", () => {
    // 2026-03-11 is EDT (UTC-4). 14:15 EDT = 18:15Z. Reset at 20:00 EDT = 00:00Z next day -> 5h 45m.
    const res = computeResetCountdown(
      "UTC",
      { resetTime: "20:00", resetTz: "America/New_York" },
      new Date("2026-03-11T18:15:00Z"),
    );
    expect(res.hours).toBe(5);
    expect(res.minutes).toBe(45);
    expect(res.resetLabel).toBe("20:00");
    expect(res.zone).toBe("America/New_York");
  });

  it("handles US DST spring-forward (23-hour trading day in America/New_York)", () => {
    // 2026-03-08 02:00 jumps to 03:00 in America/New_York.
    // At 2026-03-07 20:00 EST (2026-03-08T01:00:00Z), next 20:00 EDT is 2026-03-09T00:00:00Z (23h later).
    const res = computeResetCountdown(
      "America/New_York",
      { resetTime: "20:00", resetTz: "America/New_York" },
      new Date("2026-03-08T01:00:00Z"),
    );
    expect(res.hours).toBe(23);
    expect(res.minutes).toBe(0);
    expect(res.resetLabel).toBe("20:00");
    expect(res.zone).toBe("America/New_York");
  });

  it("handles US DST fall-back (25-hour trading day in America/New_York)", () => {
    // 2026-11-01 02:00 falls back to 01:00 in America/New_York.
    // At 2026-10-31 20:00 EDT (2026-11-01T00:00:00Z), next 20:00 EST is 2026-11-02T01:00:00Z (25h later).
    const res = computeResetCountdown(
      "America/New_York",
      { resetTime: "20:00", resetTz: "America/New_York" },
      new Date("2026-11-01T00:00:00Z"),
    );
    expect(res.hours).toBe(25);
    expect(res.minutes).toBe(0);
    expect(res.resetLabel).toBe("20:00");
    expect(res.zone).toBe("America/New_York");
  });

  it("handles half-hour offset timezones (Asia/Kolkata)", () => {
    // Asia/Kolkata is UTC+5:30. 18:00Z = 23:30 IST -> 30 minutes to 00:00 IST.
    const res = computeResetCountdown("Asia/Kolkata", null, new Date("2026-03-11T18:00:00Z"));
    expect(res.hours).toBe(0);
    expect(res.minutes).toBe(30);
    expect(res.resetLabel).toBe("00:00");
    expect(res.zone).toBe("Asia/Kolkata");
  });

  it("rounds sub-minute remaining time up to 1 minute before reset", () => {
    const res = computeResetCountdown("UTC", null, new Date("2026-03-11T23:59:30Z"));
    expect(res.hours).toBe(0);
    expect(res.minutes).toBe(1);
    expect(res.totalMinutes).toBe(1);
  });
});

describe("computeTargetProgress", () => {
  it("computes remainingDollar (including negative tradingPnL), remainingR, and percent for Challenge account", () => {
    const challenge = makeAccount({
      type: "Topstep - Challenge",
      rules: { trailingMaxDrawdown: 2000, profitTarget: 3000 },
    });

    // In drawdown (-500): remaining is 3000 - (-500) = 3500
    const neg = computeTargetProgress(challenge, -500, 0, 100);
    expect(neg.accountKind).toBe("challenge");
    expect(neg.isChallenge).toBe(true);
    expect(neg.isFunded).toBe(false);
    expect(neg.remainingDollar).toBe(3500);
    expect(neg.remainingR).toBe(35);
    expect(neg.percent).toBe(0);
    expect(neg.passed).toBe(false);

    // Partial progress (+1200): remaining is 1800, 40%
    const partial = computeTargetProgress(challenge, 1200, 0, 150);
    expect(partial.remainingDollar).toBe(1800);
    expect(partial.remainingR).toBe(12);
    expect(partial.percent).toBeCloseTo(40, 2);
    expect(partial.passed).toBe(false);

    // Passed (+3400): remaining is 0, 100%, surplus 400
    const passed = computeTargetProgress(challenge, 3400, 0, 100);
    expect(passed.remainingDollar).toBe(0);
    expect(passed.remainingR).toBe(0);
    expect(passed.percent).toBe(100);
    expect(passed.passed).toBe(true);
    expect(passed.surplus).toBe(400);
  });

  it("distinguishes Funded and Personal accounts from Challenge/Evaluation accounts", () => {
    const evaluation = makeAccount({ type: "Apex - Evaluation" });
    expect(computeTargetProgress(evaluation, 500, 0, 100).accountKind).toBe("challenge");
    expect(computeTargetProgress(evaluation, 500, 0, 100).isChallenge).toBe(true);

    const funded = makeAccount({
      type: "Topstep - Funded",
      rules: { trailingMaxDrawdown: 2000, profitTarget: 2000 },
    });
    const fundedRes = computeTargetProgress(funded, 1500, 500, 100);
    expect(fundedRes.accountKind).toBe("funded");
    expect(fundedRes.isFunded).toBe(true);
    expect(fundedRes.isChallenge).toBe(false);
    expect(fundedRes.netCushion).toBe(1000);
    expect(fundedRes.remainingDollar).toBe(500);
    expect(fundedRes.remainingR).toBe(5);

    const personal = makeAccount({
      type: "Personal",
      rules: { trailingMaxDrawdown: 2000 },
    });
    const personalRes = computeTargetProgress(personal, 800, 0, 0);
    expect(personalRes.accountKind).toBe("personal");
    expect(personalRes.isPersonal).toBe(true);
    expect(personalRes.isChallenge).toBe(false);
    expect(personalRes.remainingDollar).toBeNull();
    expect(personalRes.remainingR).toBeNull();
  });
});

describe("minutesUntilBulenoxFlat", () => {
  it("computes remaining minutes on a winter weekday (CST = UTC-6)", () => {
    // Wed 2026-01-14 14:30:00 CST = 20:30:00Z -> 89m before 15:59 CST
    expect(minutesUntilBulenoxFlat(new Date("2026-01-14T20:30:00Z"))).toBe(89);
    // Exact 120m boundary: 13:59:00 CST = 19:59:00Z
    expect(minutesUntilBulenoxFlat(new Date("2026-01-14T19:59:00Z"))).toBe(120);
  });

  it("computes remaining minutes on a summer weekday (CDT = UTC-5)", () => {
    // Wed 2026-07-15 14:30:00 CDT = 19:30:00Z -> 89m before 15:59 CDT
    expect(minutesUntilBulenoxFlat(new Date("2026-07-15T19:30:00Z"))).toBe(89);
    // Same UTC clock as winter 14:30 CST (20:30Z) is 15:30 CDT in summer -> 29m
    expect(minutesUntilBulenoxFlat(new Date("2026-07-15T20:30:00Z"))).toBe(29);
  });

  it("returns null when more than 120 minutes away", () => {
    // Wed 2026-01-14 13:58:00 CST = 19:58:00Z -> 121m away
    expect(minutesUntilBulenoxFlat(new Date("2026-01-14T19:58:00Z"))).toBeNull();
    // Morning 09:00 CDT = 14:00Z
    expect(minutesUntilBulenoxFlat(new Date("2026-07-15T14:00:00Z"))).toBeNull();
  });

  it("handles <= 30m window, sub-minute rounding, and exact 15:59:00 CT cutoff", () => {
    // 15:29:00 CST -> 30m
    expect(minutesUntilBulenoxFlat(new Date("2026-01-14T21:29:00Z"))).toBe(30);
    // 15:30:00 CST (Fri; already Sat 04:30 in UTC+7) -> 29m
    expect(minutesUntilBulenoxFlat(new Date("2026-01-16T21:30:00Z"))).toBe(29);
    // 15:58:30 CST -> 1m
    expect(minutesUntilBulenoxFlat(new Date("2026-01-14T21:58:30Z"))).toBe(1);
    // 15:59:00 CST -> 0m
    expect(minutesUntilBulenoxFlat(new Date("2026-01-14T21:59:00Z"))).toBe(0);
  });

  it("returns null after 15:59 CT", () => {
    // 15:59:01 CST
    expect(minutesUntilBulenoxFlat(new Date("2026-01-14T21:59:01Z"))).toBeNull();
    // 16:00:00 CST
    expect(minutesUntilBulenoxFlat(new Date("2026-01-14T22:00:00Z"))).toBeNull();
    // 16:00:00 CDT
    expect(minutesUntilBulenoxFlat(new Date("2026-07-15T21:00:00Z"))).toBeNull();
  });

  it("returns null on weekends (Saturday & Sunday in Chicago)", () => {
    // Sat 2026-01-17 15:30 CST
    expect(minutesUntilBulenoxFlat(new Date("2026-01-17T21:30:00Z"))).toBeNull();
    // Sun 2026-01-18 15:30 CST
    expect(minutesUntilBulenoxFlat(new Date("2026-01-18T21:30:00Z"))).toBeNull();
    // Sat 2026-07-18 15:30 CDT
    expect(minutesUntilBulenoxFlat(new Date("2026-07-18T20:30:00Z"))).toBeNull();
    // Sun 2026-07-19 15:30 CDT
    expect(minutesUntilBulenoxFlat(new Date("2026-07-19T20:30:00Z"))).toBeNull();
  });
});

describe("isBulenoxAccount", () => {
  it("matches Bulenox Challenge/Master/payoutProgram accounts and excludes Vest/Personal", () => {
    expect(isBulenoxAccount(makeAccount({ name: "Eval 50K", type: "Bulenox - Challenge", rules: { trailingMaxDrawdown: 2500 } }))).toBe(true);
    expect(isBulenoxAccount(makeAccount({ name: "Main", type: "Prop - Funded", rules: { trailingMaxDrawdown: 2000, payoutProgram: "bulenox_fast_track" } }))).toBe(true);
    expect(isBulenoxAccount(makeAccount({ name: "Vest 25K", type: "Vest - Funded", rules: { trailingMaxDrawdown: 1000, payoutProgram: "vest_funded" } }))).toBe(false);
    expect(isBulenoxAccount(makeAccount({ name: "Personal", type: "Personal", rules: { trailingMaxDrawdown: 0 } }))).toBe(false);
  });
});
