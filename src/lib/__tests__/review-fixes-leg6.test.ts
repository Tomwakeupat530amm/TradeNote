import { describe, it, expect } from "vitest";
import { formatAvgR } from "@/lib/stats";

describe("F-5 no fabricated 1R in expectancy", () => {
  it("dashboard Avg Win/Loss text is '—' without rated sample", () => {
    expect(formatAvgR(null, "loss")).toBe("—");
    expect(formatAvgR(null, "win")).toBe("—");
    expect(formatAvgR(-1.5, "loss")).toBe("-1.50R");
    expect(formatAvgR(2, "win")).toBe("+2.00R");
  });
});

import { classifyRiskInput } from "@/lib/risk";
describe("F-8 risk input classification", () => {
  it("blank stays 'no risk'", () => {
    expect(classifyRiskInput("")).toBe("blank");
    expect(classifyRiskInput("   ")).toBe("blank");
    expect(classifyRiskInput(undefined)).toBe("blank");
  });
  it("positive numbers (incl. decimal comma) are valid", () => {
    expect(classifyRiskInput("125")).toBe("valid");
    expect(classifyRiskInput("1,5")).toBe("valid");
  });
  it("non-positive or unparsable non-blank input is invalid", () => {
    expect(classifyRiskInput("0")).toBe("invalid");
    expect(classifyRiskInput("-50")).toBe("invalid");
    expect(classifyRiskInput("abc")).toBe("invalid");
  });
  it("validity.badInput (browser reports '' for '1e') is invalid, not blank", () => {
    expect(classifyRiskInput("", true)).toBe("invalid");
  });
});
