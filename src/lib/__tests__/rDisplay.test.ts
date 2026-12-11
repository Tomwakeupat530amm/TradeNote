import { describe, it, expect } from "vitest";
import { formRMultiple, hasConfiguredAccountRisk, suggestedRiskInput } from "@/lib/risk";
import { buildNewTrade } from "@/lib/tradeForm";
import type { Account } from "@/store/useAccountStore";

const configured: Account = {
  id: "a", name: "A", type: "Challenge", initialBalance: 50000,
  rules: { defaultRiskType: "$", defaultRiskValue: 100, trailingMaxDrawdown: 0 },
};
const unconfigured: Account = {
  id: "b", name: "B", type: "Personal", initialBalance: 10000,
  rules: { trailingMaxDrawdown: 0 },
};

describe("formRMultiple (R display)", () => {
  it("positive pnl with risk -> positive R", () => {
    expect(formRMultiple(230, "100")).toBe(2.3);
  });

  it("negative pnl with risk -> negative R", () => {
    expect(formRMultiple(-100, "100")).toBe(-1);
  });

  it("blank risk -> null (no risk configured)", () => {
    expect(formRMultiple(230, "")).toBeNull();
  });

  it("zero risk -> null", () => {
    expect(formRMultiple(230, "0")).toBeNull();
  });

  it("zero pnl with risk -> 0R", () => {
    expect(formRMultiple(0, "100")).toBe(0);
  });
});

describe("hasConfiguredAccountRisk + suggestedRiskInput", () => {
  it("configured account -> true, non-empty suggestion", () => {
    expect(hasConfiguredAccountRisk(configured)).toBe(true);
    expect(suggestedRiskInput(configured)).not.toBe("");
  });

  it("unconfigured account -> false, empty suggestion", () => {
    expect(hasConfiguredAccountRisk(unconfigured)).toBe(false);
    expect(suggestedRiskInput(unconfigured)).toBe("");
  });

  it("null account -> false", () => {
    expect(hasConfiguredAccountRisk(null)).toBe(false);
  });
});

describe("buildNewTrade: no setup in payload", () => {
  const base = {
    asset: "MNQ", lotSize: "1", pnl: "100", pnlSign: "+" as const,
    riskAmount: "50", riskBadInput: false, notes: "",
  };

  it("defaults setup to Unrated when not passed", () => {
    const result = buildNewTrade(base, "acc-1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.setup).toBe("Unrated");
  });

  it("stores rMultiple consistently from riskAmount", () => {
    const result = buildNewTrade({ ...base, pnl: "200", riskAmount: "100" }, "acc-1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.pnl).toBe(200);
    expect(result.value.riskAmount).toBe(100);
  });

  it("null risk yields null riskAmount", () => {
    const result = buildNewTrade({ ...base, riskAmount: "" }, "acc-1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.riskAmount).toBeNull();
  });
});
