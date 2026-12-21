import { describe, it, expect } from "vitest";
import { FIRM_TEMPLATES, getFirmTemplate, type FirmTemplateId } from "@/lib/firmTemplates";
import { PRESETS, SIMULATOR_PRESET_GROUPS } from "@/app/[locale]/simulator/useOptimizer";
import { isValidTimeZone } from "@/lib/tradingDay";

const REQUIRED_IDS: FirmTemplateId[] = [
  "custom",
  "vest_1step_5k",
  "vest_1step_25k",
  "vest_instant_25k",
  "topstep_50k",
  "topstep_100k",
  "bulenox_opt1_50k",
  "bulenox_opt2_50k",
  "apex_50k_eod",
  "apex_50k_intraday",
  "ftmo_100k",
  "fundednext_stellar_1step",
  "fundingpips_50k",
];

describe("firmTemplates", () => {
  it("contains all required firm template IDs with unique ids", () => {
    const ids = FIRM_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const reqId of REQUIRED_IDS) {
      expect(getFirmTemplate(reqId), `missing template ${reqId}`).toBeDefined();
    }
  });

  it("Vest templates use Static drawdown, no DLL by default, 0% consistency, and 20:00 America/New_York reset", () => {
    const vest5k = getFirmTemplate("vest_1step_5k")!;
    expect(vest5k.name).toBe("Vest 1-Step $5K");
    expect(vest5k.firm).toBe("Vest");
    expect(vest5k.platform).toBe("Vest");
    expect(vest5k.status).toBe("Challenge");
    expect(vest5k.initialBalance).toBe(5000);
    expect(vest5k.rules.drawdownMode).toBe("Static");
    expect(vest5k.rules.trailingMaxDrawdown).toBe(500);
    expect(vest5k.rules.trailingLockMode).toBe("none");
    expect(vest5k.rules.profitTarget).toBe(500);
    expect(vest5k.rules.maxPositions).toBe(10);
    expect(vest5k.rules.maxDailyLoss).toBeUndefined();
    expect(vest5k.rules.consistencyPercent).toBe(0);
    expect(vest5k.rules.consistencyResetOnPayout).toBe(false);
    expect(vest5k.rules.resetTime).toBe("20:00");
    expect(vest5k.rules.resetTz).toBe("America/New_York");
    expect(vest5k.rules.quickAssets).toEqual(["NAS100-PERP", "BTC-PERP", "ETH-PERP", "SOL-PERP", "XAU-PERP"]);
    expect(vest5k.simulator).toEqual({
      payoutTarget: 500,
      payoutSize: 500,
      minDays: 5,
      evalFee: 49,
    });

    // vest_1step_5k appears immediately before vest_1step_25k
    const ids = FIRM_TEMPLATES.map((t) => t.id);
    expect(ids.indexOf("vest_1step_5k")).toBe(ids.indexOf("vest_1step_25k") - 1);

    for (const id of ["vest_1step_25k", "vest_instant_25k"] as const) {
      const tpl = getFirmTemplate(id)!;
      expect(tpl.initialBalance).toBe(25000);
      expect(tpl.rules.drawdownMode).toBe("Static");
      expect(tpl.rules.maxDailyLoss).toBeUndefined();
      expect(tpl.rules.consistencyPercent).toBe(0);
      expect(tpl.rules.resetTime).toBe("20:00");
      expect(tpl.rules.resetTz).toBe("America/New_York");
    }
  });

  it("aligns Vest 1-Step $5K and all non-custom firm templates with Simulator PRESETS and preset groups", () => {
    const vestGroup = SIMULATOR_PRESET_GROUPS.find((g) => g.labelKey === "fund.groupVest");
    expect(vestGroup?.options.map((o) => o.value)).toEqual([
      "vest_1step_5k",
      "vest_1step_25k",
      "vest_instant_25k",
    ]);

    const preset5k = PRESETS.vest_1step_5k;
    expect(preset5k).toBeDefined();
    expect(preset5k).toMatchObject({
      b: 5000,
      te: 500,
      dd: 500,
      dt: "static",
      ec: 0,
      lockFloorAtStart: false,
      lockOffset: 0,
      evalFee: 49,
      dailyStop: 0,
      payoutRule: {
        standard: { tp: 500, ps: 500, fc: 0, md: 5 },
        consistency: { tp: 500, ps: 500, fc: 0, md: 5 },
      },
    });

    for (const tpl of FIRM_TEMPLATES.filter((t) => t.id !== "custom")) {
      expect(PRESETS[tpl.id], `missing simulator preset for ${tpl.id}`).toBeDefined();
      expect(PRESETS[tpl.id].b).toBe(tpl.initialBalance);
      expect(PRESETS[tpl.id].dd).toBe(tpl.rules.trailingMaxDrawdown);
      expect(PRESETS[tpl.id].evalFee).toBe(tpl.simulator?.evalFee);
    }
  });

  it("Topstep templates use EOD drawdown, starting_balance lock, and consistencyResetOnPayout", () => {
    for (const id of ["topstep_50k", "topstep_100k"] as const) {
      const tpl = getFirmTemplate(id)!;
      expect(tpl.rules.drawdownMode).toBe("End of Day");
      expect(tpl.rules.trailingLockMode).toBe("starting_balance");
      expect(tpl.rules.consistencyResetOnPayout).toBe(true);
    }
  });

  it("Bulenox Opt1/Opt2 and Apex EOD/Intraday use starting_balance_plus lock (+100) and consistencyResetOnPayout", () => {
    const opt1 = getFirmTemplate("bulenox_opt1_50k")!;
    expect(opt1.rules.drawdownMode).toBe("Intraday");
    expect(opt1.rules.maxDailyLoss).toBeUndefined();
    expect(opt1.rules.trailingLockMode).toBe("starting_balance_plus");
    expect(opt1.rules.trailingLockOffset).toBe(100);
    expect(opt1.rules.consistencyResetOnPayout).toBe(true);

    const opt2 = getFirmTemplate("bulenox_opt2_50k")!;
    expect(opt2.rules.drawdownMode).toBe("End of Day");
    expect(opt2.rules.maxDailyLoss).toBeGreaterThan(0);
    expect(opt2.rules.trailingLockMode).toBe("starting_balance_plus");
    expect(opt2.rules.trailingLockOffset).toBe(100);
    expect(opt2.rules.consistencyResetOnPayout).toBe(true);

    const apexEod = getFirmTemplate("apex_50k_eod")!;
    expect(apexEod.rules.drawdownMode).toBe("End of Day");
    expect(apexEod.rules.trailingLockMode).toBe("starting_balance_plus");
    expect(apexEod.rules.trailingLockOffset).toBe(100);
    expect(apexEod.rules.consistencyResetOnPayout).toBe(true);

    const apexIntra = getFirmTemplate("apex_50k_intraday")!;
    expect(apexIntra.rules.drawdownMode).toBe("Intraday");
    expect(apexIntra.rules.trailingLockMode).toBe("starting_balance_plus");
    expect(apexIntra.rules.trailingLockOffset).toBe(100);
    expect(apexIntra.rules.consistencyResetOnPayout).toBe(true);
  });

  it("FTMO, FundedNext, FundingPips templates have valid Static drawdown and DLL", () => {
    for (const id of ["ftmo_100k", "fundednext_stellar_1step", "fundingpips_50k"] as const) {
      const tpl = getFirmTemplate(id)!;
      expect(tpl.rules.drawdownMode).toBe("Static");
      expect(tpl.rules.maxDailyLoss).toBeGreaterThan(0);
    }
  });

  it("every template with resetTz specifies a valid IANA timezone and valid HH:mm resetTime", () => {
    for (const tpl of FIRM_TEMPLATES) {
      if (tpl.rules.resetTz) {
        expect(isValidTimeZone(tpl.rules.resetTz), `${tpl.id}: ${tpl.rules.resetTz}`).toBe(true);
      }
      if (tpl.rules.resetTime) {
        expect(tpl.rules.resetTime).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
      }
    }
  });
});
