import { describe, it, expect } from "vitest";
import {
  computeSimBreachFloor,
  simulatePhase,
  runOptimizerSimulation,
  type SimPhaseInput,
} from "../optimizerMath";
import type { OptimizerParams } from "../useOptimizer";

/** Deterministic sequence RNG: cycles through provided values in [0, 1). */
function seqRng(values: number[]): () => number {
  let idx = 0;
  return () => {
    const v = values[idx % values.length];
    idx++;
    return v;
  };
}

describe("optimizerMath", () => {
  it("computeSimBreachFloor handles static, trailing/eod unlocked, and trailing/eod locked with offset", () => {
    // Static: always bal - dd regardless of peak
    expect(computeSimBreachFloor(25000, 32000, 2000, "static", false, 0)).toBe(23000);
    expect(computeSimBreachFloor(25000, 32000, 2000, "static", true, 100)).toBe(23000);

    // Trailing unlocked: peak - dd
    expect(computeSimBreachFloor(50000, 51500, 2000, "trailing", false, 0)).toBe(49500);
    expect(computeSimBreachFloor(50000, 55000, 2000, "trailing", false, 0)).toBe(53000);

    // Trailing locked at starting balance (Topstep: lockFloor = 50,000)
    expect(computeSimBreachFloor(50000, 51500, 2000, "eod", true, 0)).toBe(49500);
    expect(computeSimBreachFloor(50000, 52000, 2000, "eod", true, 0)).toBe(50000);
    expect(computeSimBreachFloor(50000, 56000, 2000, "eod", true, 0)).toBe(50000);

    // Trailing locked at starting balance + $100 (Bulenox/Apex: lockFloor = 50,100)
    expect(computeSimBreachFloor(50000, 52550, 2500, "trailing", true, 100)).toBe(50050);
    expect(computeSimBreachFloor(50000, 52600, 2500, "trailing", true, 100)).toBe(50100);
    expect(computeSimBreachFloor(50000, 60000, 2500, "trailing", true, 100)).toBe(50100);
  });

  it("static vs eod vs trailing behave distinctly on the same intraday win-then-pullback sequence", () => {
    // Sequence: W (+1500) -> L (-1000) -> L (-1000) within 1 day (tpa = 4), then W (+1500) -> W (+1500) -> W (+1500)
    // bal = 50,000, dd = 2,000, risk = 1,000, rr = 1.5 (win = +1,500, loss = -1,000), target = 3,500
    // After T1 (+1500): bal = 51,500
    // After T2 (-1000): bal = 50,500
    // After T3 (-1000): bal = 49,500
    //   - Trailing (Intraday): peak was 51,500 -> floor = 49,500 -> b <= floor => BUST on T3!
    //   - EOD: day hasn't ended yet -> peak still 50,000 -> floor = 48,000 => SURVIVES T3!
    //   - Static: floor always 48,000 => SURVIVES T3!
    const base: Omit<SimPhaseInput, "ddType" | "rng"> = {
      bal: 50000,
      target: 3500,
      dd: 2000,
      consistency: 0,
      wr: 0.5,
      risk: 1000,
      rr: 1.5,
      maxTrades: 10,
      tpa: 4,
      ds: 0,
      dt: 0,
      lockFloorAtStart: false,
      lockOffset: 0,
    };
    const outcomes = [0.1, 0.9, 0.9, 0.1, 0.1, 0.1, 0.1]; // W, L, L, W, W, W, W

    const trailingRes = simulatePhase({ ...base, ddType: "trailing", rng: seqRng(outcomes) });
    expect(trailingRes.busted).toBe(true);
    expect(trailingRes.passed).toBe(false);
    expect(trailingRes.trades).toBe(3);

    const eodRes = simulatePhase({ ...base, ddType: "eod", rng: seqRng(outcomes) });
    expect(eodRes.busted).toBe(false);
    expect(eodRes.passed).toBe(true);

    const staticRes = simulatePhase({ ...base, ddType: "static", rng: seqRng(outcomes) });
    expect(staticRes.busted).toBe(false);
    expect(staticRes.passed).toBe(true);
  });

  it("lockFloorAtStart prevents busting when pulling back after locking above starting balance", () => {
    // bal = 50,000, dd = 2,000, risk = 1,000, rr = 1.5 (+1,500 / -1,000), target = 6,000
    // T1: W (+1500) -> 51,500
    // T2: W (+1500) -> 53,000 (unlocked floor = 51,000; locked@start floor = 50,000)
    // T3: W (+1500) -> 54,500 (unlocked floor = 52,500; locked@start floor = 50,000)
    // T4: L (-1000) -> 53,500
    // T5: L (-1000) -> 52,500 -> unlocked busts (52,500 <= 52,500)! locked@start survives (floor = 50,000)!
    // T6..T8: W (+1500) x3 -> 57,000 (passes target 56,000!)
    const outcomes = [0.1, 0.1, 0.1, 0.9, 0.9, 0.1, 0.1, 0.1];
    const base: Omit<SimPhaseInput, "lockFloorAtStart" | "rng"> = {
      bal: 50000,
      target: 6000,
      dd: 2000,
      ddType: "trailing",
      lockOffset: 0,
      consistency: 0,
      wr: 0.5,
      risk: 1000,
      rr: 1.5,
      maxTrades: 20,
      tpa: 5,
      ds: 0,
      dt: 0,
    };

    const unlocked = simulatePhase({ ...base, lockFloorAtStart: false, rng: seqRng(outcomes) });
    expect(unlocked.busted).toBe(true);
    expect(unlocked.trades).toBe(5);

    const locked = simulatePhase({ ...base, lockFloorAtStart: true, rng: seqRng(outcomes) });
    expect(locked.busted).toBe(false);
    expect(locked.passed).toBe(true);
  });

  it("runOptimizerSimulation produces higher survival for static than trailing under identical seeded PRNG", () => {
    const makeRng = () => {
      let s = 123456789;
      return () => {
        s = (Math.imul(1664525, s) + 1013904223) >>> 0;
        return s / 4294967296;
      };
    };

    const baseParams: OptimizerParams = {
      bal: 50000,
      tgtE: 3000,
      tgtP: 3000,
      dd: 2000,
      ddType: "trailing",
      lockFloorAtStart: false,
      lockOffset: 0,
      ec: 0,
      wr: 0.5,
      rrv: 1.5,
      dRisk: 500,
      maxT: 200,
      ds: 0,
      dt: 0,
      tpd: 10,
      conc: 2,
      sv: "risk",
      smn: 500,
      smx: 500,
      sst: 100,
    };

    const trailingOut = runOptimizerSimulation(baseParams, { nSim: 400, rng: makeRng() });
    const staticOut = runOptimizerSimulation({ ...baseParams, ddType: "static" }, { nSim: 400, rng: makeRng() });

    expect(staticOut.results).toHaveLength(1);
    expect(trailingOut.results).toHaveLength(1);
    expect(staticOut.results[0].payout_rate).toBeGreaterThan(trailingOut.results[0].payout_rate);
    expect(staticOut.results[0].bust_rate).toBeLessThan(trailingOut.results[0].bust_rate);
  });
});
