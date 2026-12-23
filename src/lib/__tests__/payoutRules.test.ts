import { describe, expect, it } from "vitest";
import {
  computePayoutStatus,
  formatShortCalendarDate,
  nextBulenoxPayoutDates,
  type PayoutStatus,
} from "@/lib/payoutRules";
import type { Account, PayoutProgram } from "@/store/useAccountStore";

const account = (payoutProgram: PayoutProgram, extra: Partial<Account> = {}, rules = {}): Account => ({
  id: "a",
  name: "A",
  type: "Bulenox - Funded",
  initialBalance: 50_000,
  rules: { payoutProgram, trailingMaxDrawdown: 2500, drawdownMode: "Intraday", trailingLockMode: "starting_balance_plus", ...rules },
  ...extra,
});
/** One trade per day from 2026-03-01 (or `month`). */
const days = (pnls: number[], month = "03") =>
  pnls.map((pnl, i) => ({ accountId: "a", pnl, date: `2026-${month}-${String(i + 1).padStart(2, "0")}T12:00:00Z` }));
const even = (total: number, n = 10, month = "03") => days(Array(n).fill(total / n), month);
const paid = (amount: number, date = "2026-02-01T00:00:00Z") => ({ id: date + amount, accountId: "a", amount, date });
const run = (acc: Account, trades: ReturnType<typeof days>, payouts: ReturnType<typeof paid>[] = [], now = "2026-03-11T12:00:00Z") =>
  computePayoutStatus(acc, trades, payouts, { tz: "UTC", now: new Date(now) });
const row = <K extends PayoutStatus["conditions"][number]["key"]>(s: PayoutStatus | null, key: K) =>
  s!.conditions.find((c) => c.key === key) as Extract<PayoutStatus["conditions"][number], { key: K }>;

describe("Bulenox Master", () => {
  const acc = account("bulenox_master");

  it("needs $53,600 to request $1,000", () => {
    expect(run(acc, even(3600))).toMatchObject({ eligible: true, available: 1000, receive: 900 });
    const short = run(acc, even(3599));
    expect(short).toMatchObject({ eligible: false, available: 0 });
    expect(row(short, "balance").missing).toBe(1);
    expect(row(short, "minimum")).toMatchObject({ ok: false, missing: 1 });
  });

  it("fails a $2,500 best day of $5,000 and passes at $7,500", () => {
    const at = (total: number) => run(acc, days([2500, ...Array(8).fill(250), total - 4500]));
    expect(row(at(5000), "bestDay")).toMatchObject({ ok: false, percent: 50, missing: 1250 });
    expect(row(at(7500), "bestDay").ok).toBe(true);
  });

  it("passes at exactly 40% and counts day 9 versus 10", () => {
    expect(row(run(acc, days([1600, ...Array(8).fill(300), 0])), "bestDay")).toMatchObject({ ok: true, percent: 40 });
    expect(row(run(acc, even(3600, 9)), "days")).toMatchObject({ ok: false, have: 9, missing: 1 });
    expect(row(run(acc, even(3600, 10)), "days").ok).toBe(true);
  });

  it("caps payout 3 by size and payout 4 below half of total profit", () => {
    // $6,000 left on the account after the earlier payouts.
    expect(run(acc, even(8000), [paid(1000), paid(1000, "2026-02-02T00:00:00Z")])!.available).toBe(1500);
    const three = [paid(1000), paid(1000, "2026-02-02T00:00:00Z"), paid(1000, "2026-02-03T00:00:00Z")];
    expect(run(acc, even(9000), three)!.available).toBe(2999);
  });

  it("starts a new cycle after a payout", () => {
    const status = run(acc, even(8000), [paid(1000, "2026-03-20T00:00:00Z")]);
    expect(row(status, "days")).toMatchObject({ have: 0, missing: 10 });
    expect(row(status, "bestDay").ok).toBe(false);
    expect(status!.available).toBe(0);
  });

  it("warns at 5 days without a trade, not at 4", () => {
    const trades = even(3600); // last trade 2026-03-10
    expect(run(acc, trades, [], "2026-03-14T12:00:00Z")!.inactiveDays).toBeNull();
    expect(run(acc, trades, [], "2026-03-15T12:00:00Z")!.inactiveDays).toBe(5);
  });

  it("returns nothing for an unknown size, a non-funded or an unset account", () => {
    expect(run(account("bulenox_master", { initialBalance: 60_000 }), even(9000))).toBeNull();
    expect(run(account("bulenox_master", { type: "Bulenox - Challenge" }), even(9000))).toBeNull();
    expect(run(account(undefined as unknown as PayoutProgram), even(9000))).toBeNull();
  });
});

describe("Fast Track", () => {
  const acc = account("bulenox_fast_track", {}, { trailingMaxDrawdown: 2000 });

  it("takes $2,000 at $53,000, then needs $54,000 after a $1,000 payout", () => {
    expect(run(acc, even(3000))).toMatchObject({ eligible: true, available: 2000 });
    const payout = [paid(1000, "2026-03-20T00:00:00Z")];
    const second = (profit: number) => run(acc, [...even(3000), ...even(profit, 10, "04")], payout, "2026-04-11T12:00:00Z");
    expect(row(second(1999), "goal")).toMatchObject({ ok: false, missing: 1 });
    expect(second(2000)!.eligible).toBe(true);
  });
});

describe("Momentum Master", () => {
  const acc = account("bulenox_momentum", {}, { trailingMaxDrawdown: 2000 });

  it("needs 5 days of at least $150 and a $53,000 balance", () => {
    expect(run(acc, even(3000, 5))).toMatchObject({ eligible: true, available: 1000 });
    expect(row(run(acc, days([800, 800, 800, 800, 149])), "days")).toMatchObject({ have: 4, missing: 1 });
  });

  it("needs the later-cycle goal after a payout", () => {
    const status = run(acc, [...even(6000, 5), ...even(1999, 5, "04")], [paid(1000, "2026-03-20T00:00:00Z")]);
    expect(row(status, "goal")).toMatchObject({ ok: false, need: 2000, missing: 1 });
  });
});

describe("Vest", () => {
  const vest = (profitSplit?: number) =>
    account("vest_funded", { type: "Vest - Funded", initialBalance: 5000 }, { profitSplit });

  it("pays the split share of the profit", () => {
    expect(run(vest(95), days([100]))).toMatchObject({ eligible: true, available: 100, receive: 95 });
    expect(run(vest(), days([100]))).toMatchObject({ eligible: true, receive: null });
  });

  it("needs a share of at least $1", () => {
    expect(run(vest(70), days([1]))!.eligible).toBe(false);
    expect(run(vest(70), days([2]))!.eligible).toBe(true);
  });
});

describe("broker match without the history before it", () => {
  const acc = account("bulenox_master", {}, { brokerMatch: { at: "2026-02-28T00:00:00Z", balance: 57_000 } });
  const tenDays = even(1000);

  it("never says eligible and sets the flag", () => {
    expect(run(acc, tenDays)).toMatchObject({ historyIncomplete: true, eligible: false, available: 0 });
  });

  it("clears after a payout recorded after the match", () => {
    expect(run(acc, tenDays, [paid(1000, "2026-02-28T12:00:00Z")])!.historyIncomplete).toBe(false);
    expect(run(acc, tenDays, [paid(1000)])!.historyIncomplete).toBe(true);
  });

  it("does not affect Vest", () => {
    const vest = account("vest_funded", {}, { brokerMatch: acc.rules.brokerMatch });
    expect(run(vest, tenDays)!.historyIncomplete).toBe(false);
  });
});

describe("nextBulenoxPayoutDates", () => {
  it("returns this Friday and following Wednesday on Wednesday", () => {
    expect(nextBulenoxPayoutDates(new Date("2026-12-23T18:00:00Z"))).toEqual({
      cutoffDate: "2026-12-25",
      payoutDate: "2026-12-30",
    });
  });

  it("handles Friday before and at/after the 23:59 CT cutoff (including year rollover)", () => {
    // 2026-12-25 23:58 CST = 2026-12-26T05:58:00Z
    expect(nextBulenoxPayoutDates(new Date("2026-12-26T05:58:00Z"))).toEqual({
      cutoffDate: "2026-12-25",
      payoutDate: "2026-12-30",
    });
    // 2026-12-25 23:59 CST = 2026-12-26T05:59:00Z
    expect(nextBulenoxPayoutDates(new Date("2026-12-26T05:59:00Z"))).toEqual({
      cutoffDate: "2027-01-01",
      payoutDate: "2027-01-06",
    });
  });

  it("advances to next week on Saturday and Sunday in Chicago", () => {
    expect(nextBulenoxPayoutDates(new Date("2026-12-26T12:00:00Z"))).toEqual({
      cutoffDate: "2027-01-01",
      payoutDate: "2027-01-06",
    });
    expect(nextBulenoxPayoutDates(new Date("2026-12-27T18:00:00Z"))).toEqual({
      cutoffDate: "2027-01-01",
      payoutDate: "2027-01-06",
    });
  });

  it("stays accurate across America/Chicago spring-forward and fall-back DST boundaries", () => {
    // Spring forward: Sun 2026-03-08 (CST UTC-6 -> CDT UTC-5)
    expect(nextBulenoxPayoutDates(new Date("2026-03-07T05:58:00Z"))).toEqual({
      cutoffDate: "2026-03-06",
      payoutDate: "2026-03-11",
    });
    expect(nextBulenoxPayoutDates(new Date("2026-03-07T05:59:00Z"))).toEqual({
      cutoffDate: "2026-03-13",
      payoutDate: "2026-03-18",
    });
    // Next Friday in CDT (UTC-5): 23:58 CDT is 04:58Z, 23:59 CDT is 04:59Z
    expect(nextBulenoxPayoutDates(new Date("2026-03-14T04:58:00Z"))).toEqual({
      cutoffDate: "2026-03-13",
      payoutDate: "2026-03-18",
    });
    expect(nextBulenoxPayoutDates(new Date("2026-03-14T04:59:00Z"))).toEqual({
      cutoffDate: "2026-03-20",
      payoutDate: "2026-03-25",
    });
    // Fall back: Sun 2026-11-01 (CDT UTC-5 -> CST UTC-6)
    expect(nextBulenoxPayoutDates(new Date("2026-10-31T04:58:00Z"))).toEqual({
      cutoffDate: "2026-10-30",
      payoutDate: "2026-11-04",
    });
    expect(nextBulenoxPayoutDates(new Date("2026-11-07T05:58:00Z"))).toEqual({
      cutoffDate: "2026-11-06",
      payoutDate: "2026-11-11",
    });
  });

  it("formats short calendar dates for EN and VI without timezone drift", () => {
    expect(formatShortCalendarDate("2026-12-25", "en")).toBe("Dec 25");
    expect(formatShortCalendarDate("2027-01-06", "en")).toBe("Jan 6");
    expect(formatShortCalendarDate("2026-12-25", "vi")).toBe("25/12");
    expect(formatShortCalendarDate("2027-01-06", "vi")).toBe("6/1");
  });
});
