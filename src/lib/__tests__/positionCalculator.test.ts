import { describe, it, expect } from "vitest";
import {
  calculatePerpsPosition,
  calculateFuturesPosition,
  calculateForexPosition,
  suggestCalculatorMode,
  FUTURES_PRESETS,
  FOREX_PRESETS,
} from "@/lib/positionCalculator";

describe("positionCalculator", () => {
  describe("calculatePerpsPosition", () => {
    it("computes qty, notional, margin, and stopDistancePct for Long and Short perps", () => {
      const longRes = calculatePerpsPosition({
        riskDollar: 100,
        entryPrice: 100000,
        stopLossPrice: 98000, // 2% SL ($2000 away)
        leverage: 10,
        marketCategory: "crypto",
        bufferRemaining: 2000,
      });

      expect(longRes.valid).toBe(true);
      expect(longRes.side).toBe("Long");
      expect(longRes.stopDistancePct).toBe(2);
      expect(longRes.qty).toBe(0.05); // $100 / $2000
      expect(longRes.notionalUsd).toBe(5000); // 0.05 * 100000
      expect(longRes.marginRequiredUsd).toBe(500); // 5000 / 10
      expect(longRes.weekendLeverageWarning).toBe(false);
      expect(longRes.bufferDangerWarning).toBe(false);

      const shortRes = calculatePerpsPosition({
        riskDollar: 200,
        entryPrice: 2500,
        stopLossPrice: 2550,
        leverage: 5,
        marketCategory: "crypto",
        bufferRemaining: 150,
      });

      expect(shortRes.valid).toBe(true);
      expect(shortRes.side).toBe("Short");
      expect(shortRes.qty).toBe(4);
      expect(shortRes.notionalUsd).toBe(10000);
      expect(shortRes.marginRequiredUsd).toBe(2000);
      expect(shortRes.bufferDangerWarning).toBe(true); // 200 > 150
    });

    it("triggers weekend leverage warning for index_fx > 5x and metals > 3x, never for crypto", () => {
      expect(
        calculatePerpsPosition({
          riskDollar: 100,
          entryPrice: 20000,
          stopLossPrice: 19900,
          leverage: 5,
          marketCategory: "index_fx",
        }).weekendLeverageWarning,
      ).toBe(false);

      expect(
        calculatePerpsPosition({
          riskDollar: 100,
          entryPrice: 20000,
          stopLossPrice: 19900,
          leverage: 6,
          marketCategory: "index_fx",
        }).weekendLeverageWarning,
      ).toBe(true);

      expect(
        calculatePerpsPosition({
          riskDollar: 100,
          entryPrice: 2650,
          stopLossPrice: 2640,
          leverage: 3,
          marketCategory: "metals",
        }).weekendLeverageWarning,
      ).toBe(false);

      expect(
        calculatePerpsPosition({
          riskDollar: 100,
          entryPrice: 2650,
          stopLossPrice: 2640,
          leverage: 4,
          marketCategory: "metals",
        }).weekendLeverageWarning,
      ).toBe(true);

      expect(
        calculatePerpsPosition({
          riskDollar: 100,
          entryPrice: 60000,
          stopLossPrice: 59000,
          leverage: 20,
          marketCategory: "crypto",
        }).weekendLeverageWarning,
      ).toBe(false);
    });

    it("returns valid: false when entry equals stop loss or inputs are non-positive", () => {
      const invalid = calculatePerpsPosition({
        riskDollar: 100,
        entryPrice: 100,
        stopLossPrice: 100,
        leverage: 5,
        marketCategory: "crypto",
      });
      expect(invalid.valid).toBe(false);
      expect(invalid.qty).toBe(0);
    });
  });

  describe("calculateFuturesPosition", () => {
    it("exposes all 8 CME presets (MNQ, NQ, MES, ES, MGC, GC, MCL, CL)", () => {
      expect(FUTURES_PRESETS.map((p) => p.symbol)).toEqual([
        "MNQ",
        "NQ",
        "MES",
        "ES",
        "MGC",
        "GC",
        "MCL",
        "CL",
      ]);
    });

    it("floors contracts strictly to integer, reports actualRiskDollar, and warns on maxPositions / buffer / tooSmall", () => {
      // MNQ ($2/pt), 20pt stop = $40/contract. $100 risk -> 2.5 -> floor = 2 contracts ($80 actual risk)
      const res = calculateFuturesPosition({
        riskDollar: 100,
        stopPoints: 20,
        dollarPerPoint: 2,
        maxPositions: 5,
        bufferRemaining: 1000,
      });
      expect(res.valid).toBe(true);
      expect(res.contracts).toBe(2);
      expect(res.riskPerContract).toBe(40);
      expect(res.actualRiskDollar).toBe(80);
      expect(res.tooSmallWarning).toBe(false);
      expect(res.maxPositionsExceededWarning).toBe(false);
      expect(res.bufferDangerWarning).toBe(false);

      // Risk too small for 1 NQ contract ($20/pt * 10pt = $200 > $150)
      const tooSmall = calculateFuturesPosition({
        riskDollar: 150,
        stopPoints: 10,
        dollarPerPoint: 20,
      });
      expect(tooSmall.contracts).toBe(0);
      expect(tooSmall.actualRiskDollar).toBe(0);
      expect(tooSmall.tooSmallWarning).toBe(true);

      // Exceeds maxPositions (7 > 5) and exceeds bufferRemaining (300 > 250)
      const overMax = calculateFuturesPosition({
        riskDollar: 300,
        stopPoints: 20,
        dollarPerPoint: 2,
        maxPositions: 5,
        bufferRemaining: 250,
      });
      expect(overMax.contracts).toBe(7);
      expect(overMax.maxPositionsExceededWarning).toBe(true);
      expect(overMax.bufferDangerWarning).toBe(true);
    });
  });

  describe("calculateForexPosition", () => {
    it("exposes standard CFD presets (EURUSD, XAUUSD, USDJPY, US100)", () => {
      expect(FOREX_PRESETS.map((p) => p.symbol)).toEqual(["EURUSD", "XAUUSD", "USDJPY", "US100"]);
    });

    it("floors lots strictly to 0.01 increments, computes actualRiskDollar, and flags < 0.01 lot", () => {
      // EURUSD ($10/pip/lot), 35 pip SL -> $350/lot. $100 risk -> 0.2857 -> floor 0.28 lot ($98 actual risk)
      const res = calculateForexPosition({
        riskDollar: 100,
        stopPips: 35,
        pipValuePerLot: 10,
        bufferRemaining: 500,
      });
      expect(res.valid).toBe(true);
      expect(res.lots).toBe(0.28);
      expect(res.actualRiskDollar).toBe(98);
      expect(res.tooSmallWarning).toBe(false);
      expect(res.bufferDangerWarning).toBe(false);

      // Exact boundary: $140 / (100 * 10) = 0.14 lot (IEEE-754 drift must NOT floor 0.14 down to 0.13)
      const exact = calculateForexPosition({
        riskDollar: 140,
        stopPips: 100,
        pipValuePerLot: 10,
      });
      expect(exact.lots).toBe(0.14);
      expect(exact.actualRiskDollar).toBe(140);

      // Too small (< 0.01 lot): $5 risk on 100 pip SL ($10/pip) -> 0.005 -> 0.00 lot + red warning
      const tiny = calculateForexPosition({
        riskDollar: 5,
        stopPips: 100,
        pipValuePerLot: 10,
      });
      expect(tiny.lots).toBe(0);
      expect(tiny.actualRiskDollar).toBe(0);
      expect(tiny.tooSmallWarning).toBe(true);
    });
  });

  describe("suggestCalculatorMode", () => {
    it("maps accounts by firm name and quickAssets to perps, futures, or forex", () => {
      expect(suggestCalculatorMode({ name: "Vest 1-Step $25K", rules: { trailingMaxDrawdown: 2000 } })).toBe("perps");
      expect(suggestCalculatorMode({ name: "Topstep $50K", rules: { trailingMaxDrawdown: 2000 } })).toBe("futures");
      expect(suggestCalculatorMode({ name: "Bulenox Option 2", rules: { trailingMaxDrawdown: 2500 } })).toBe("futures");
      expect(suggestCalculatorMode({ name: "Apex 50K EOD", rules: { trailingMaxDrawdown: 2500 } })).toBe("futures");
      expect(suggestCalculatorMode({ name: "FTMO $100K", rules: { trailingMaxDrawdown: 10000 } })).toBe("forex");
      expect(suggestCalculatorMode({ name: "FundedNext Stellar", rules: { trailingMaxDrawdown: 3000 } })).toBe("forex");
      expect(suggestCalculatorMode({ name: "FundingPips 50K", rules: { trailingMaxDrawdown: 5000 } })).toBe("forex");
      expect(
        suggestCalculatorMode({
          name: "My Custom Account",
          rules: { trailingMaxDrawdown: 1000, quickAssets: ["BTC-PERP", "ETH-PERP"] },
        }),
      ).toBe("perps");
      expect(
        suggestCalculatorMode({
          name: "My Custom Account",
          rules: { trailingMaxDrawdown: 1000, quickAssets: ["XAUUSD", "EURUSD"] },
        }),
      ).toBe("forex");
    });
  });
});
