import { describe, it, expect } from "vitest";
import {
  DEFAULT_QUICK_ASSETS,
  parseQuickAssetsInput,
  formatQuickAssetsInput,
  resolveQuickAssets,
} from "@/lib/quickAssets";
import { getFirmTemplate } from "@/lib/firmTemplates";

describe("quickAssets helpers", () => {
  it("parses comma-separated strings with trim, uppercase, and deduplication", () => {
    expect(parseQuickAssetsInput(" btc-perp, eth-perp , BTC-PERP, , sol-perp ")).toEqual([
      "BTC-PERP",
      "ETH-PERP",
      "SOL-PERP",
    ]);
    expect(parseQuickAssetsInput("")).toEqual([]);
    expect(parseQuickAssetsInput("   ,  , ")).toEqual([]);
  });

  it("formats asset arrays back to comma-separated string", () => {
    expect(formatQuickAssetsInput(["MNQ", "NQ", "MES"])).toBe("MNQ, NQ, MES");
    expect(formatQuickAssetsInput(undefined)).toBe("");
    expect(formatQuickAssetsInput([])).toBe("");
  });

  it("prioritizes activeAccount.rules.quickAssets and keeps first element as default", () => {
    const account = {
      rules: {
        trailingMaxDrawdown: 2000,
        quickAssets: ["btc-perp", "ETH-PERP", "SOL-PERP", "XAU-PERP", "NQ-PERP"],
      },
    };
    const trades = [
      { asset: "NVDA-PERP", date: "2026-12-16T10:00:00Z" },
      { asset: "ETH-PERP", date: "2026-12-16T09:00:00Z" },
    ];
    const resolved = resolveQuickAssets(account, trades);
    expect(resolved[0]).toBe("BTC-PERP");
    expect(resolved).toEqual([
      "BTC-PERP",
      "ETH-PERP",
      "SOL-PERP",
      "XAU-PERP",
      "NQ-PERP",
      "NVDA-PERP",
    ]);
  });

  it("falls back to recent account trades then DEFAULT_QUICK_ASSETS when account has no quickAssets", () => {
    const account = { rules: { trailingMaxDrawdown: 2000 } };
    expect(resolveQuickAssets(account, [])).toEqual([...DEFAULT_QUICK_ASSETS]);

    const resolved = resolveQuickAssets(account, [
      { asset: "XAU-PERP", date: "2026-12-16T08:00:00Z" },
      { asset: "BTC-PERP", date: "2026-12-16T12:00:00Z" },
    ]);
    expect(resolved[0]).toBe("BTC-PERP");
    expect(resolved[1]).toBe("XAU-PERP");
    expect(resolved.length).toBeLessThanOrEqual(8);
  });

  it("caps resolved quickAssets to maxChips (default 8)", () => {
    const account = {
      rules: {
        trailingMaxDrawdown: 2000,
        quickAssets: ["A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8", "A9", "A10"],
      },
    };
    expect(resolveQuickAssets(account, [])).toHaveLength(8);
    expect(resolveQuickAssets(account, [], 6)).toHaveLength(6);
  });
});

describe("FIRM_TEMPLATES quickAssets defaults", () => {
  it("configures crypto/index -PERP assets for Vest templates", () => {
    for (const id of ["vest_1step_5k", "vest_1step_25k", "vest_instant_25k"] as const) {
      expect(getFirmTemplate(id)?.rules.quickAssets).toEqual([
        "NAS100-PERP",
        "BTC-PERP",
        "ETH-PERP",
        "SOL-PERP",
        "XAU-PERP",
      ]);
    }
  });

  it("configures CME futures assets for Topstep, Bulenox, and Apex templates", () => {
    for (const id of [
      "topstep_50k",
      "topstep_100k",
      "bulenox_opt1_50k",
      "bulenox_opt2_50k",
      "apex_50k_eod",
      "apex_50k_intraday",
    ] as const) {
      expect(getFirmTemplate(id)?.rules.quickAssets).toEqual([
        "MNQ",
        "NQ",
        "MES",
        "ES",
        "MGC",
        "GC",
      ]);
    }
  });

  it("configures FX/CFD assets for FTMO, FundedNext, and FundingPips templates", () => {
    for (const id of ["ftmo_100k", "fundednext_stellar_1step", "fundingpips_50k"] as const) {
      expect(getFirmTemplate(id)?.rules.quickAssets).toEqual([
        "XAUUSD",
        "EURUSD",
        "GBPUSD",
        "US100",
        "US30",
      ]);
    }
  });

  it("configures default assets for Custom template", () => {
    expect(getFirmTemplate("custom")?.rules.quickAssets).toEqual([
      "MNQ",
      "NQ",
      "MES",
      "ES",
      "XAUUSD",
      "EURUSD",
    ]);
  });
});
