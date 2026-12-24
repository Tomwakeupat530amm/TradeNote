import { describe, it, expect } from "vitest";
import { runMonteCarloSimulation, type MonteCarloInput } from "../monteCarloEngine";
import { computeProbabilityEstimate, createSeededRng, quantile } from "../monteCarloStats";
import { buildSweepSteps, calculateBiz, runOptimizerSimulation, simulatePhase, type SimPhaseInput } from "../optimizerMath";
import type { OptimizerParams } from "../useOptimizer";

/** Deterministic sequence RNG: below 0.5 wins, above loses. */
const seq = (values: number[]) => {
  let i = 0;
  return () => values[i++ % values.length];
};
const W = 0.1;
const L = 0.9;

const base: MonteCarloInput = {
  initialBalance: 50000, profitTarget: 3000, maxDrawdown: 2000, ddType: "eod",
  horizonTrades: 100, runs: 200, seed: 7, source: "parametric",
  winRate: 0.5, rewardRisk: 1.5, riskAmount: 500,
};
const sim = (over: Partial<MonteCarloInput> = {}, rng?: () => number) =>
  runMonteCarloSimulation({ ...base, ...over }, { rng });

describe("Monte Carlo primitives", () => {
  it("mulberry32 is deterministic per seed", () => {
    const take = (seed: number) => Array.from({ length: 5 }, createSeededRng(seed));
    expect(take(42)).toEqual(take(42));
    expect(take(42)).not.toEqual(take(43));
    expect(sim().finalEquity).toEqual(sim().finalEquity);
    expect(sim({ seed: 8 }).finalEquity.mean).not.toBe(sim().finalEquity.mean);
  });

  it("uses Hyndman-Fan type 7 quantiles", () => {
    expect(quantile([1, 2, 3, 4], 0.25)).toBe(1.75);
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([1, 2, 3, 4], 0.95)).toBeCloseTo(3.85, 12);
    expect(quantile([9], 0.05)).toBe(9);
    expect(quantile([], 0.5)).toBe(0);
  });

  it("computes MCSE and a Wilson interval", () => {
    const p = computeProbabilityEstimate(25, 100);
    expect(p.mcse).toBeCloseTo(Math.sqrt((0.25 * 0.75) / 100), 12);
    expect(p.ci95LowPercent).toBeLessThan(25);
    expect(p.ci95HighPercent).toBeGreaterThan(25);
    expect(computeProbabilityEstimate(0, 100).ci95HighPercent).toBeGreaterThan(0);
  });
});

describe("runMonteCarloSimulation", () => {
  it("pass, ruin and timeout sum to 100%", () => {
    const o = sim({ horizonTrades: 12, runs: 500 });
    expect(o.timeoutRate.hits).toBeGreaterThan(0);
    expect(o.passRate.percent + o.ruinRate.percent + o.timeoutRate.percent).toBeCloseTo(100, 9);
  });

  it("separates static, EOD and intraday trailing drawdown", () => {
    const over = { riskAmount: 1000, profitTarget: 3500, tradesPerDay: 4, runs: 1, horizonTrades: 7 };
    const path = [W, L, L, W, W, W, W];
    expect(sim({ ...over, ddType: "trailing" }, seq(path)).ruinRate.percent).toBe(100);
    expect(sim({ ...over, ddType: "eod" }, seq(path)).passRate.percent).toBe(100);
    expect(sim({ ...over, ddType: "static" }, seq(path)).passRate.percent).toBe(100);
  });

  it("locks the trailing floor at starting balance + $100", () => {
    // +1500 x3 puts the peak at 54,500; two losses reach 52,500.
    const over = { ddType: "trailing" as const, riskAmount: 1000, profitTarget: 20000, runs: 1, horizonTrades: 5 };
    const path = [W, W, W, L, L];
    expect(sim(over, seq(path)).ruinRate.percent).toBe(100);
    expect(sim({ ...over, lockFloorAtStart: true, lockOffset: 100 }, seq(path)).ruinRate.percent).toBe(0);
  });

  it("handles 0 trades, 0%/100% win rate, zero risk and a single run", () => {
    const empty = sim({ source: "empirical", historicalPnls: [] });
    expect(empty.isEmptySample).toBe(true);
    expect(empty.passRate.percent).toBe(0);
    expect(sim({ winRate: 0 }).ruinRate.percent).toBe(100);
    expect(sim({ winRate: 1 }).passRate.percent).toBe(100);
    expect(sim({ riskAmount: 0 }).timeoutRate.percent).toBe(100);
    const one = sim({ runs: 1 });
    expect(one.finalEquity.p5).toBe(one.finalEquity.p95);
    const junk = sim({ initialBalance: NaN, winRate: Infinity, riskAmount: NaN, horizonTrades: NaN });
    expect(Number.isFinite(junk.finalEquity.mean)).toBe(true);
  });

  it("bootstraps real trades, iid or in blocks, and flags small samples", () => {
    const pnls = [100, -100, -100, -100, 100, 100];
    const iid = sim({ source: "empirical", historicalPnls: pnls, profitTarget: 0, maxDrawdown: 0 });
    expect(iid.isSmallSample).toBe(true);
    expect(iid.mode).toBe("survival");
    // Blocks of 3 starting at index 0 replay the history in order.
    const block = sim(
      { source: "empirical", historicalPnls: pnls, bootstrapMode: "block", runs: 1, horizonTrades: 3, profitTarget: 0 },
      () => 0,
    );
    expect(block.finalEquity.p50).toBe(49900);
    expect(sim({ source: "empirical", historicalPnls: Array(30).fill(10) }).isSmallSample).toBe(false);
  });
});

describe("optimizer math fixes", () => {
  const phase: SimPhaseInput = {
    bal: 50000, target: 0, dd: 0, ddType: "static", consistency: 0, wr: 0.5,
    risk: 100, rr: 1, maxTrades: 10, tpa: 3, ds: 0, dt: 0,
  };

  it("restarts the day counter after an early daily stop", () => {
    // Day 1 stops after 1 loss. Day 2 must still allow 3 trades, so the EOD
    // peak is 50,100 (net of W, L, W), not the 50,100 → 50,200 intraday mark.
    const res = simulatePhase({
      ...phase, ddType: "eod", dd: 500, target: 5000, ds: 100, maxTrades: 4, rng: seq([L, W, W, L]),
    });
    expect(res.breachFloor).toBe(49500);
  });

  it("accepts an exact consistency boundary despite float error", () => {
    const res = simulatePhase({
      ...phase, target: 300, consistency: 1 / 3 - 1e-13, tpa: 1, rng: () => W,
    });
    expect(res.passed).toBe(true);
    expect(res.trades).toBe(3);
  });

  it("guards sweep steps", () => {
    expect(buildSweepSteps(100, 500, 0)).toEqual([100]);
    expect(buildSweepSteps(100, 500, -5)).toEqual([100]);
    expect(buildSweepSteps(0, 1e9, 0.001)).toHaveLength(50);
    expect(buildSweepSteps(1, 2, 0.5)).toEqual([1, 1.5, 2]);
  });

  it("keeps business numbers finite and charges setup cost once", () => {
    const biz = { tpd: 20, conc: 5, fee: 100, psize: 2000, minD: 5, pending: 5, activationFee: 50, profitSplit: 0.9 };
    for (const [er, pr] of [[0, 0], [0.5, 0], [1, 1]]) {
      Object.values(calculateBiz(er, pr, 0, biz)).forEach((v) => expect(Number.isFinite(v)).toBe(true));
    }
    Object.values(calculateBiz(0.5, 0.2, 0, { ...biz, conc: 0, psize: 0 })).forEach((v) =>
      expect(Number.isFinite(v)).toBe(true));
    const r = calculateBiz(0.5, 0.25, 20, biz);
    expect(r.setupCost).toBe(20 * 100 + 5 * 50);
    expect(r.annual).toBeCloseTo(12 * r.pr2 - r.setupCost, 6);
    expect(r.rv).toBeCloseTo(r.np * 1800, 6);
  });

  it("splits sweep outcomes into payout, bust and timeout totalling 100%", () => {
    const params: OptimizerParams = {
      bal: 50000, tgtE: 3000, tgtP: 3000, dd: 2000, ddType: "eod", ec: 0, wr: 0.5, rrv: 1.5,
      dRisk: 300, maxT: 20, ds: 0, dt: 0, tpd: 10, conc: 2, sv: "risk", smn: 300, smx: 300, sst: 0,
    };
    const run = () => runOptimizerSimulation(params, { nSim: 500, seed: 3 }).results[0];
    const r = run();
    expect(r).toEqual(run());
    expect(r.timeout_rate).toBeGreaterThan(0);
    expect(r.payout_rate + r.bust_rate + r.timeout_rate).toBeCloseTo(100, 9);
  });
});
