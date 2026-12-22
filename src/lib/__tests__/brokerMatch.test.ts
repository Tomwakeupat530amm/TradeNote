import { describe, it, expect } from "vitest";
import { buildBrokerMatch, preMatchDate, type BrokerMatchInput } from "@/lib/brokerMatch";
import { computePropRiskSnapshot } from "@/lib/propRisk";
import type { Account, BrokerMatch } from "@/store/useAccountStore";

const now = new Date("2026-03-10T12:00:00Z");
const field = (raw: string, touched = true) => ({ raw, touched });
const build = (over: Partial<BrokerMatchInput>) =>
  buildBrokerMatch({ balance: field(""), threshold: field(""), current: null, fallbackBalance: 50_000, now, ...over });

describe("buildBrokerMatch", () => {
  it("stores what was typed, and nothing when both are empty", () => {
    expect(build({ balance: field("50200"), threshold: field("49000") }).match).toEqual({
      at: now.toISOString(), balance: 50_200, threshold: 49_000,
    });
    expect(build({})).toEqual({});
  });

  it("carries today's number for a field that was only prefilled", () => {
    const current = { currentBalance: 50_900, breachLevel: 49_100 };
    expect(build({ balance: field("50200", false), threshold: field("49300"), current }).match).toMatchObject({
      balance: 50_900, threshold: 49_300,
    });
  });

  it("rejects non-positive numbers and a threshold not below the balance", () => {
    expect(build({ balance: field("-1") }).error).toBe("positive");
    expect(build({ balance: field("49000"), threshold: field("49000") }).error).toBe("below");
    expect(build({ threshold: field("50000") }).error).toBe("below");
  });
});

describe("preMatchDate", () => {
  const account = (brokerMatch?: BrokerMatch): Account => ({
    id: "a",
    name: "50K",
    type: "Bulenox - Funded",
    initialBalance: 50_000,
    rules: { trailingMaxDrawdown: 2500, drawdownMode: "Intraday", brokerMatch },
  });
  const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();

  it("asks only shortly after a balance was matched", () => {
    expect(preMatchDate(account(), now)).toBeNull();
    expect(preMatchDate(account({ at: ago(7), balance: 50_400 }), now)).toBeNull();
    expect(preMatchDate(account({ at: ago(-1), balance: 50_400 }), now)).toBeNull();
    expect(preMatchDate(account({ at: ago(1), threshold: 49_000 }), now)).toBeNull();
    expect(preMatchDate(account({ at: ago(1), balance: 50_400 }), now)).not.toBeNull();
  });

  it("dates an included trade so it is not added on top of the matched balance", () => {
    const matched = account({ at: ago(1), balance: 50_400 });
    const balanceWith = (date: Date) =>
      computePropRiskSnapshot([{ accountId: "a", pnl: 400, date: date.toISOString() }], matched, { tz: "UTC", now })
        .currentBalance;
    expect(balanceWith(preMatchDate(matched, now)!)).toBe(50_400);
    expect(balanceWith(now)).toBe(50_800);
  });
});
