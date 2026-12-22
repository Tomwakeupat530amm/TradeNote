import { describe, it, expect } from "vitest";
import { buildBrokerMatch, type BrokerMatchInput } from "@/lib/brokerMatch";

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
