import type { OptimizerParams, SimResult, StratRow, BizParams, BizResult } from "./useOptimizer";
import {
  clamp,
  createSeededRng,
  DEFAULT_MC_SEED,
  safeFinite,
} from "./monteCarloStats";

export type SimDrawdownType = "static" | "eod" | "trailing";

export const MAX_SWEEP_STEPS = 50;

export function buildSweepSteps(smn: number, smx: number, sst: number, maxSteps = MAX_SWEEP_STEPS): number[] {
  const min = safeFinite(smn, 0);
  const max = safeFinite(smx, min);
  const step = safeFinite(sst, 0);
  if (step <= 0 || max < min) return [min];
  const steps: number[] = [];
  for (let v = min; v <= max + 1e-9 && steps.length < maxSteps; v = Math.round((v + step) * 1e6) / 1e6) {
    steps.push(v);
  }
  return steps.length > 0 ? steps : [min];
}

function pathSeed(seed: number, path: number): number {
  return (Math.imul(path + 1, 0x9e3779b1) ^ Math.trunc(seed)) >>> 0;
}

export interface SimPhaseInput {
  bal: number;
  target: number;
  dd: number;
  ddType: SimDrawdownType;
  lockFloorAtStart?: boolean;
  lockOffset?: number;
  consistency: number;
  wr: number;
  risk: number;
  rr: number;
  maxTrades: number;
  tpa: number;
  ds: number;
  dt: number;
  seed?: number;
  rng?: () => number;
}

export interface SimPhaseResult {
  passed: boolean;
  busted: boolean;
  trades: number;
  finalBalance: number;
  breachFloor: number;
}

/**
 * Pure breach-floor calculation for Monte Carlo simulator:
 * - static: fixed at `bal - dd` forever.
 * - eod / trailing: `pk - dd`, optionally capped at `bal + lockOffset` when `lockFloorAtStart` is enabled.
 */
export function computeSimBreachFloor(
  bal: number,
  pk: number,
  dd: number,
  ddType: SimDrawdownType,
  lockFloorAtStart = false,
  lockOffset = 0,
): number {
  if (ddType === "static") {
    return bal - dd;
  }
  const rawFloor = pk - dd;
  if (lockFloorAtStart) {
    const safeOffset = Number.isFinite(lockOffset) && lockOffset >= 0 ? lockOffset : 0;
    return Math.min(rawFloor, bal + safeOffset);
  }
  return rawFloor;
}

/**
 * Simulates a single prop-firm phase (Eval or Funded) trade-by-trade.
 * - trailing: updates peak after every trade.
 * - eod: updates peak only when a simulated trading day closes (t % tpa === 0 or daily stop/target hit).
 * - static: peak never moves the breach floor.
 */
export function simulatePhase(input: SimPhaseInput): SimPhaseResult {
  const bal = Math.max(0, safeFinite(input.bal, 50000));
  const target = safeFinite(input.target, 0);
  const dd = Math.max(0, safeFinite(input.dd, 0));
  const ddType = input.ddType ?? "trailing";
  const lockFloorAtStart = Boolean(input.lockFloorAtStart);
  const lockOffset = Math.max(0, safeFinite(input.lockOffset ?? 0, 0));
  const consistency = clamp(safeFinite(input.consistency, 0), 0, 1);
  const wr = clamp(safeFinite(input.wr, 0.5), 0, 1);
  const risk = Math.max(0, safeFinite(input.risk, 0));
  const rr = Math.max(0, safeFinite(input.rr, 0));
  const maxTrades = Math.max(0, Math.round(safeFinite(input.maxTrades, 0)));
  const tpa = Math.max(1, Math.round(safeFinite(input.tpa, 1)));
  const ds = Math.max(0, safeFinite(input.ds, 0));
  const dt = Math.max(0, safeFinite(input.dt, 0));
  const rng = input.rng ?? createSeededRng(input.seed ?? DEFAULT_MC_SEED);

  if (target <= 0) {
    return {
      passed: true,
      busted: false,
      trades: 0,
      finalBalance: bal,
      breachFloor: computeSimBreachFloor(bal, bal, dd, ddType, lockFloorAtStart, lockOffset),
    };
  }

  let b = bal;
  let pk = bal;
  let md = 0;
  let dp = 0;
  let tradesToday = 0;

  for (let t = 1; t <= maxTrades; t++) {
    const pn = risk > 0 ? (rng() < wr ? risk * rr : -risk) : 0;
    b += pn;
    dp += pn;
    tradesToday++;

    if (ddType === "trailing" && b > pk) {
      pk = b;
    }

    const floor = computeSimBreachFloor(bal, pk, dd, ddType, lockFloorAtStart, lockOffset);
    if (dd > 0 && b <= floor) {
      return { passed: false, busted: true, trades: t, finalBalance: Math.max(0, b), breachFloor: floor };
    }

    if (b >= bal + target) {
      const cm = Math.max(md, dp);
      if (consistency === 0 || cm <= (b - bal) * consistency + 1e-9) {
        return { passed: true, busted: false, trades: t, finalBalance: b, breachFloor: floor };
      }
    }

    const dayEnded =
      tradesToday >= tpa ||
      (ds > 0 && dp <= -ds) ||
      (dt > 0 && dp >= dt);

    if (dayEnded) {
      if (ddType === "eod" && b > pk) {
        pk = b;
      }
      if (dp > md) md = dp;
      dp = 0;
      tradesToday = 0;
    }
  }

  return {
    passed: false,
    busted: false,
    trades: maxTrades,
    finalBalance: Math.max(0, b),
    breachFloor: computeSimBreachFloor(bal, pk, dd, ddType, lockFloorAtStart, lockOffset),
  };
}

export function runOptimizerSimulation(
  params: OptimizerParams,
  options: { nSim?: number; seed?: number; rng?: () => number; onProgress?: (progress: number) => void } = {},
): { results: SimResult[]; bestIndex: number } {
  const {
    bal,
    tgtE,
    tgtP,
    dd,
    ddType = "trailing",
    lockFloorAtStart = false,
    lockOffset = 0,
    ec,
    wr,
    rrv,
    dRisk,
    maxT,
    ds,
    dt,
    tpd,
    conc,
    sv,
    smn,
    smx,
    sst,
    fundedConsistency = 0,
  } = params;
  const nSim = Math.max(1, Math.round(safeFinite(options.nSim ?? 5000, 5000)));
  const seed = safeFinite(options.seed ?? DEFAULT_MC_SEED, DEFAULT_MC_SEED);
  const tpa = Math.max(1, Math.ceil(tpd / Math.max(1, conc)));

  const steps = buildSweepSteps(smn, smx, sst);

  const resArr: SimResult[] = [];

  for (let i = 0; i < steps.length; i++) {
    const stepVal = steps[i];
    const risk = sv === "risk" ? stepVal : dRisk;
    const wr2 = sv === "wr" ? stepVal / 100 : wr;
    const rr2 = sv === "rr" ? stepVal : rrv;
    const ev = wr2 * (risk * rr2) - (1 - wr2) * risk;

    let ep = 0;
    let pp = 0;
    let bc = 0;
    let te = 0;
    let me = 999999;
    let tp = 0;
    let mp = 999999;

    for (let j = 0; j < nSim; j++) {
      // Common random numbers: path j sees the same stream at every sweep step.
      const rng = options.rng ?? createSeededRng(pathSeed(seed, j));
      const evalRes = simulatePhase({
        bal,
        target: tgtE,
        dd,
        ddType,
        lockFloorAtStart,
        lockOffset,
        consistency: ec,
        wr: wr2,
        risk,
        rr: rr2,
        maxTrades: maxT,
        tpa,
        ds,
        dt,
        rng,
      });

      if (!evalRes.passed) {
        if (evalRes.busted) bc++;
        continue;
      }

      ep++;
      te += evalRes.trades;
      if (evalRes.trades < me) me = evalRes.trades;

      const fundedRes = simulatePhase({
        bal,
        target: tgtP,
        dd,
        ddType,
        lockFloorAtStart,
        lockOffset,
        consistency: fundedConsistency,
        wr: wr2,
        risk,
        rr: rr2,
        maxTrades: maxT,
        tpa,
        ds,
        dt,
        rng,
      });

      if (fundedRes.passed) {
        pp++;
        tp += fundedRes.trades;
        if (fundedRes.trades < mp) mp = fundedRes.trades;
      } else if (fundedRes.busted) {
        bc++;
      }
    }

    resArr.push({
      val: stepVal,
      eval_rate: (ep / nSim) * 100,
      payout_rate: (pp / nSim) * 100,
      bust_rate: (bc / nSim) * 100,
      timeout_rate: ((nSim - pp - bc) / nSim) * 100,
      eval_avg: ep > 0 ? Math.round(te / ep) : 0,
      eval_min: ep > 0 ? me : "--",
      payout_avg: pp > 0 ? Math.round(tp / pp) : 0,
      payout_min: pp > 0 ? mp : "--",
      ev,
    });

    if (options.onProgress && (i % 2 === 0 || i === steps.length - 1)) {
      options.onProgress(Math.round(((i + 1) / steps.length) * 100));
    }
  }

  let bestIndex = -1;
  let bestScore = -999999;
  resArr.forEach((r, i) => {
    const score = r.ev * r.payout_rate;
    if (score > bestScore && r.bust_rate < 50) {
      bestScore = score;
      bestIndex = i;
    }
  });

  return { results: resArr, bestIndex };
}

export function runStratifiedSimulation(
  r: SimResult,
  params: OptimizerParams,
  options: { nSim?: number; seed?: number; rng?: () => number } = {},
): StratRow[] {
  const {
    bal,
    tgtP,
    dd,
    ddType = "trailing",
    lockFloorAtStart = false,
    lockOffset = 0,
    wr,
    rrv,
    ds,
    dt,
    tpd,
    conc,
    smn,
    smx,
    sst,
  } = params;
  const nSim = options.nSim ?? 1500;
  const seed = safeFinite(options.seed ?? DEFAULT_MC_SEED, DEFAULT_MC_SEED);
  const tpa = Math.max(1, Math.ceil(tpd / Math.max(1, conc)));
  const p1 = r.val;
  const p2s = buildSweepSteps(smn, smx, sst).filter((v) => v !== p1);
  const halfTarget = tgtP * 0.5;
  const srs: StratRow[] = [];

  for (const p2 of p2s) {
    let pc = 0;
    let nf = 0;
    let tt = 0;

    for (let i = 0; i < nSim; i++) {
      let b = bal;
      let pk = bal;
      let dp = 0;
      let bu = false;
      let pa = false;
      let tr = 0;
      let today = 0;
      const rng = options.rng ?? createSeededRng(pathSeed(seed, i));

      for (let t = 1; t <= 500; t++) {
        tr++;
        today++;
        const pn = rng() < wr ? p1 * rrv : -p1;
        b += pn;
        dp += pn;
        if (ddType === "trailing" && b > pk) pk = b;
        const floor = computeSimBreachFloor(bal, pk, dd, ddType, lockFloorAtStart, lockOffset);
        if (b <= floor) {
          bu = true;
          break;
        }
        if (b >= bal + halfTarget) {
          pa = true;
          break;
        }
        const dayEnded = today >= tpa || (ds > 0 && dp <= -ds) || (dt > 0 && dp >= dt);
        if (dayEnded) {
          if (ddType === "eod" && b > pk) pk = b;
          dp = 0;
          today = 0;
        }
      }

      if (bu || !pa) continue;
      nf++;
      dp = 0;
      today = 0;

      for (let t = 1; t <= 500; t++) {
        tr++;
        today++;
        const pn = rng() < wr ? p2 * rrv : -p2;
        b += pn;
        dp += pn;
        if (ddType === "trailing" && b > pk) pk = b;
        const floor = computeSimBreachFloor(bal, pk, dd, ddType, lockFloorAtStart, lockOffset);
        if (b <= floor) break;
        if (b >= bal + tgtP) {
          pc++;
          tt += tr;
          break;
        }
        const dayEnded = today >= tpa || (ds > 0 && dp <= -ds) || (dt > 0 && dp >= dt);
        if (dayEnded) {
          if (ddType === "eod" && b > pk) pk = b;
          dp = 0;
          today = 0;
        }
      }
    }

    const sv = nf > 0 ? (pc / nf) * 100 : 0;
    const pr = (pc / nSim) * 100;
    const at = pc > 0 ? Math.round(tt / pc) : 0;
    srs.push({ p2, sv, pr, at });
  }

  srs.sort((a, b) => b.pr - a.pr);
  return srs;
}

/**
 * Monthly business model. `er` / `pr` are eval-pass and payout probabilities (0..1),
 * `ap` is average trades to payout. Zero rates yield finite zeros, never Infinity.
 */
export function calculateBiz(er: number, pr: number, ap: number, params: BizParams): BizResult {
  const TRADING_DAYS = 22;
  const conc = Math.max(0, safeFinite(params.conc, 0));
  const tpd = Math.max(0, safeFinite(params.tpd, 0));
  const fee = Math.max(0, safeFinite(params.fee, 0));
  const actFee = Math.max(0, safeFinite(params.activationFee ?? 0, 0));
  const split = clamp(safeFinite(params.profitSplit ?? 1, 1), 0, 1);
  const payout = Math.max(0, safeFinite(params.psize, 0)) * split;
  const minD = Math.max(1, safeFinite(params.minD, 1));
  const pending = Math.max(0, safeFinite(params.pending, 0));
  const pass = clamp(er, 0, 1);

  const tpa = Math.max(1, Math.ceil(tpd / Math.max(1, conc)));
  const fs = pass > 0 ? Math.min(1, clamp(pr, 0, 1) / pass) : 0;
  const fd = Math.max(safeFinite(ap, 0) / tpa, minD);
  const cycles = TRADING_DAYS / fd;
  const nb = pass > 0 ? conc * cycles * (1 - fs) : 0;
  const np = conc * cycles * fs;
  const en = pass > 0 ? nb / pass : 0;
  const setupEvals = pass > 0 ? Math.ceil((conc + pending) / pass) : 0;
  const setupCost = setupEvals * fee + (pass > 0 ? conc * actFee : 0);
  const ex = en * fee + nb * actFee;
  const rv = np * payout;
  const pr2 = rv - ex;
  return {
    setupEvals,
    setupCost,
    en,
    fs,
    np,
    fd,
    ex,
    rv,
    pr2,
    roi: ex > 0 ? (pr2 / ex) * 100 : 0,
    breakeven: payout > 0 ? Math.ceil(ex / payout) : 0,
    costFunded: conc > 0 ? Math.ceil(setupCost / conc) : 0,
    multiplier: ex > 0 ? rv / ex : 0,
    annual: pr2 * 12 - setupCost,
  };
}
