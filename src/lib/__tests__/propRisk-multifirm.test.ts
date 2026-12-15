import { describe, it, expect } from "vitest";
import type { Account } from "@/store/useAccountStore";
import {
  computeHighWaterMark,
  computePropRiskSnapshot,
  computeConsistency,
  resolveDrawdownMode,
  type PropRiskTrade,
  type PropRiskPayout,
} from "@/lib/propRisk";

const BASE_OPTS = { tz: "UTC", override: null, now: new Date("2026-03-10T20:00:00Z") };

function makeAccount(overrides: Partial<Account> & { rules?: Partial<Account["rules"]> } = {}): Account {
  const { rules, ...rest } = overrides;
  return {
    id: "acc-1",
    name: "Test Account",
    type: "Funded",
    initialBalance: 50000,
    ...rest,
    rules: {
      trailingMaxDrawdown: 2000,
      defaultRiskType: "$",
      defaultRiskValue: 200,
      ...rules,
    },
  };
}

describe("propRisk multi-firm math", () => {
  it("(a) Static drawdown + payout (Vest): payout shrinks balance and buffer, keeps tradingPnL and fixed breachLevel", () => {
    const account = makeAccount({
      initialBalance: 25000,
      rules: {
        drawdownMode: "Static",
        trailingMaxDrawdown: 2000,
        defaultRiskType: "$",
        defaultRiskValue: 250,
      },
    });
    const trades: PropRiskTrade[] = [
      { accountId: "acc-1", pnl: 1200, date: "2026-03-01T14:00:00Z" },
      { accountId: "acc-1", pnl: 800, date: "2026-03-02T14:00:00Z" },
    ];
    const payouts: PropRiskPayout[] = [
      { id: "p-1", accountId: "acc-1", amount: 1000, date: "2026-03-03T12:00:00Z" },
    ];

    expect(resolveDrawdownMode(account)).toBe("Static");

    const beforePayout = computePropRiskSnapshot(trades, account, BASE_OPTS);
    expect(beforePayout.drawdownMode).toBe("Static");
    expect(beforePayout.tradingPnL).toBe(2000);
    expect(beforePayout.totalPayouts).toBe(0);
    expect(beforePayout.currentBalance).toBe(27000);
    expect(beforePayout.highWaterMark).toBe(25000);
    expect(beforePayout.breachLevel).toBe(23000);
    expect(beforePayout.bufferRemaining).toBe(4000);
    expect(beforePayout.currentDrawdown).toBe(0);
    expect(beforePayout.isTrailingLocked).toBe(false);

    const afterPayout = computePropRiskSnapshot(trades, account, { ...BASE_OPTS, payouts });
    expect(afterPayout.tradingPnL).toBe(2000);
    expect(afterPayout.totalPnL).toBe(2000);
    expect(afterPayout.totalPayouts).toBe(1000);
    expect(afterPayout.currentBalance).toBe(26000);
    expect(afterPayout.highWaterMark).toBe(25000);
    expect(afterPayout.breachLevel).toBe(23000);
    expect(afterPayout.bufferRemaining).toBe(3000);
    expect(afterPayout.currentDrawdown).toBe(0);
    expect(afterPayout.liveBullets).toBe(12); // 3000 / 250
    expect(afterPayout.isTrailingLocked).toBe(false);
  });

  it("(b) EOD trailing + lock at starting_balance (Topstep 50K): locks floor at initialBalance and payout does not drag breachLevel down", () => {
    const account = makeAccount({
      initialBalance: 50000,
      rules: {
        drawdownMode: "End of Day",
        trailingMaxDrawdown: 2000,
        trailingLockMode: "starting_balance",
        defaultRiskType: "$",
        defaultRiskValue: 200,
      },
    });

    // Day 1 closed at +$1,500 -> HWM 51,500 -> unlocked, breach = 49,500
    const tradesBeforeLock: PropRiskTrade[] = [
      { accountId: "acc-1", pnl: 1500, date: "2026-03-01T15:00:00Z" },
    ];
    const snapBeforeLock = computePropRiskSnapshot(tradesBeforeLock, account, BASE_OPTS);
    expect(snapBeforeLock.isTrailingLocked).toBe(false);
    expect(snapBeforeLock.highWaterMark).toBe(51500);
    expect(snapBeforeLock.breachLevel).toBe(49500);
    expect(snapBeforeLock.bufferRemaining).toBe(2000);

    // Day 2 closed at +$3,500 (cumulative +$5,000, balance 55,000) -> locked at 50,000
    const tradesLocked: PropRiskTrade[] = [
      ...tradesBeforeLock,
      { accountId: "acc-1", pnl: 3500, date: "2026-03-02T15:00:00Z" },
    ];
    const payouts: PropRiskPayout[] = [
      { id: "p-1", accountId: "acc-1", amount: 2500, date: "2026-03-03T12:00:00Z" },
    ];
    const snapLocked = computePropRiskSnapshot(tradesLocked, account, { ...BASE_OPTS, payouts });
    expect(snapLocked.isTrailingLocked).toBe(true);
    expect(snapLocked.tradingPnL).toBe(5000);
    expect(snapLocked.totalPayouts).toBe(2500);
    expect(snapLocked.currentBalance).toBe(52500);
    expect(snapLocked.breachLevel).toBe(50000);
    expect(snapLocked.bufferRemaining).toBe(2500);
    expect(snapLocked.currentDrawdown).toBe(0);
    expect(snapLocked.drawdownPercentage).toBe(0);

    // Large payout bringing balance down to breach floor -> bufferRemaining = 0, never negative
    const hugePayout: PropRiskPayout[] = [
      { id: "p-2", accountId: "acc-1", amount: 5200, date: "2026-03-04T12:00:00Z" },
    ];
    const snapAtFloor = computePropRiskSnapshot(tradesLocked, account, { ...BASE_OPTS, payouts: hugePayout });
    expect(snapAtFloor.isTrailingLocked).toBe(true);
    expect(snapAtFloor.breachLevel).toBe(50000);
    expect(snapAtFloor.currentBalance).toBe(49800);
    expect(snapAtFloor.bufferRemaining).toBe(0);
  });

  it("(c) Intraday trailing + lock at starting_balance_plus (Bulenox 50K): locks floor at initialBalance + offset (default 100)", () => {
    const account = makeAccount({
      initialBalance: 50000,
      rules: {
        drawdownMode: "Intraday",
        trailingMaxDrawdown: 2500,
        trailingLockMode: "starting_balance_plus",
        trailingLockOffset: 100,
      },
    });

    // Peak reaches 52,550 -> raw breach 50,050 < 50,100 -> still unlocked
    const belowLock: PropRiskTrade[] = [
      { accountId: "acc-1", pnl: 2550, date: "2026-03-01T10:00:00Z" },
    ];
    const snapBelow = computePropRiskSnapshot(belowLock, account, BASE_OPTS);
    expect(snapBelow.isTrailingLocked).toBe(false);
    expect(snapBelow.breachLevel).toBe(50050);

    // Peak reaches 53,500 -> locked at 50,100; then loses 2,000 -> balance 51,500
    const afterLock: PropRiskTrade[] = [
      { accountId: "acc-1", pnl: 3500, date: "2026-03-01T10:00:00Z" },
      { accountId: "acc-1", pnl: -2000, date: "2026-03-01T14:00:00Z" },
    ];
    const snapAfter = computePropRiskSnapshot(afterLock, account, BASE_OPTS);
    expect(snapAfter.isTrailingLocked).toBe(true);
    expect(snapAfter.breachLevel).toBe(50100);
    expect(snapAfter.currentBalance).toBe(51500);
    expect(snapAfter.bufferRemaining).toBe(1400);
    // Effective reference for locked floor 50,100 + 2,500 = 52,600 -> drawdown = 52,600 - 51,500 = 1,100
    expect(snapAfter.currentDrawdown).toBe(1100);
    expect(snapAfter.drawdownPercentage).toBeCloseTo(44, 5);
  });

  it("(d) Chronological interleaving of trade and payout on the same day affects Intraday HWM accurately", () => {
    const account = makeAccount({
      initialBalance: 50000,
      rules: {
        drawdownMode: "Intraday",
        trailingMaxDrawdown: 2500,
        trailingLockMode: "none",
      },
    });
    const trades: PropRiskTrade[] = [
      { accountId: "acc-1", pnl: 1000, date: "2026-03-05T10:00:00Z" },
      { accountId: "acc-1", pnl: 800, date: "2026-03-05T14:00:00Z" },
    ];

    // Payout at 12:00 (between trade 1 and trade 2): 50k -> 51k -> 50.5k -> 51.3k => HWM = 51,300
    const payoutBetween: PropRiskPayout[] = [
      { id: "p-mid", accountId: "acc-1", amount: 500, date: "2026-03-05T12:00:00Z" },
    ];
    const hwmBetween = computeHighWaterMark(trades, account, "Intraday", "UTC", null, BASE_OPTS.now, payoutBetween);
    expect(hwmBetween).toBe(51300);

    // Payout at 16:00 (after both trades): 50k -> 51k -> 51.8k -> 51.3k => HWM = 51,800
    const payoutAfter: PropRiskPayout[] = [
      { id: "p-after", accountId: "acc-1", amount: 500, date: "2026-03-05T16:00:00Z" },
    ];
    const hwmAfter = computeHighWaterMark(trades, account, "Intraday", "UTC", null, BASE_OPTS.now, payoutAfter);
    expect(hwmAfter).toBe(51800);

    // Ignores payouts belonging to other accounts
    const otherAccPayout: PropRiskPayout[] = [
      { id: "p-other", accountId: "acc-other", amount: 500, date: "2026-03-05T12:00:00Z" },
    ];
    expect(computeHighWaterMark(trades, account, "Intraday", "UTC", null, BASE_OPTS.now, otherAccPayout)).toBe(51800);
  });

  it("(e) consistencyResetOnPayout evaluates only trades after the latest payout and handles non-positive PnL safely", () => {
    const account = makeAccount({
      rules: {
        trailingMaxDrawdown: 2000,
        consistencyPercent: 40,
        consistencyResetOnPayout: true,
      },
    });

    const trades: PropRiskTrade[] = [
      // Pre-payout huge single day (would violate consistency if included)
      { accountId: "acc-1", pnl: 4000, date: "2026-03-01T15:00:00Z" },
      // Post-payout balanced days: 300, 350, 350 -> max 350 / 1000 = 35% <= 40%
      { accountId: "acc-1", pnl: 300, date: "2026-03-04T15:00:00Z" },
      { accountId: "acc-1", pnl: 350, date: "2026-03-05T15:00:00Z" },
      { accountId: "acc-1", pnl: 350, date: "2026-03-06T15:00:00Z" },
    ];
    const payouts: PropRiskPayout[] = [
      { id: "p-1", accountId: "acc-1", amount: 2000, date: "2026-03-03T12:00:00Z" },
    ];

    // With reset enabled: only post-payout trades count -> 35% (not violated)
    const afterReset = computeConsistency(trades, account, "UTC", null, payouts);
    expect(afterReset.currentConsistency).toBeCloseTo(35, 5);
    expect(afterReset.maxDailyProfit).toBe(350);
    expect(afterReset.isViolated).toBe(false);

    // With reset disabled: all trades count -> 4000 / 5000 = 80% (violated)
    const noResetAcc = makeAccount({
      rules: { trailingMaxDrawdown: 2000, consistencyPercent: 40, consistencyResetOnPayout: false },
    });
    const withoutReset = computeConsistency(trades, noResetAcc, "UTC", null, payouts);
    expect(withoutReset.currentConsistency).toBeCloseTo(80, 5);
    expect(withoutReset.isViolated).toBe(true);

    // Post-payout PnL <= 0 (or no trades after payout): must not divide by 0 or violate
    const losingPostPayout: PropRiskTrade[] = [
      { accountId: "acc-1", pnl: 4000, date: "2026-03-01T15:00:00Z" },
      { accountId: "acc-1", pnl: 200, date: "2026-03-04T15:00:00Z" },
      { accountId: "acc-1", pnl: -300, date: "2026-03-05T15:00:00Z" },
    ];
    const negativeRes = computeConsistency(losingPostPayout, account, "UTC", null, payouts);
    expect(negativeRes.currentConsistency).toBe(0);
    expect(negativeRes.isViolated).toBe(false);

    const zeroTradesAfter = computeConsistency(
      [{ accountId: "acc-1", pnl: 4000, date: "2026-03-01T15:00:00Z" }],
      account,
      "UTC",
      null,
      payouts,
    );
    expect(zeroTradesAfter.currentConsistency).toBe(0);
    expect(zeroTradesAfter.isViolated).toBe(false);
  });

  it("(f) Legacy account without new rule fields behaves identically to previous default behavior", () => {
    const legacyAccount: Account = {
      id: "legacy-1",
      name: "Old Acc",
      type: "Challenge",
      initialBalance: 50000,
      rules: {
        trailingMaxDrawdown: 2500,
      },
    };
    const trades: PropRiskTrade[] = [
      { accountId: "legacy-1", pnl: 3000, date: "2026-03-01T12:00:00Z" },
      { accountId: "legacy-1", pnl: -500, date: "2026-03-02T12:00:00Z" },
    ];
    const snap = computePropRiskSnapshot(trades, legacyAccount, BASE_OPTS);
    expect(snap.drawdownMode).toBe("Intraday");
    expect(snap.tradingPnL).toBe(2500);
    expect(snap.totalPnL).toBe(2500);
    expect(snap.totalPayouts).toBe(0);
    expect(snap.currentBalance).toBe(52500);
    expect(snap.highWaterMark).toBe(53000);
    expect(snap.breachLevel).toBe(50500);
    expect(snap.currentDrawdown).toBe(500);
    expect(snap.bufferRemaining).toBe(2000);
    expect(snap.isTrailingLocked).toBe(false);
  });
});
