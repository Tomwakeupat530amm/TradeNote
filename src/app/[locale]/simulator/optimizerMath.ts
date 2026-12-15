import type { OptimizerParams, SimResult, StratRow } from "./useOptimizer";

export type SimDrawdownType = "static" | "eod" | "trailing";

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
  const {
    bal,
    target,
    dd,
    ddType,
    lockFloorAtStart = false,
    lockOffset = 0,
    consistency,
    wr,
    risk,
    rr,
    maxTrades,
    tpa,
    ds,
    dt,
    rng = Math.random,
  } = input;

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

  for (let t = 1; t <= maxTrades; t++) {
    const pn = rng() < wr ? risk * rr : -risk;
    b += pn;
    dp += pn;

    if (ddType === "trailing" && b > pk) {
      pk = b;
    }

    const floor = computeSimBreachFloor(bal, pk, dd, ddType, lockFloorAtStart, lockOffset);
    if (b <= floor) {
      return { passed: false, busted: true, trades: t, finalBalance: b, breachFloor: floor };
    }

    if (b >= bal + target) {
      const cm = Math.max(md, dp);
      if (consistency === 0 || cm <= (b - bal) * consistency) {
        return { passed: true, busted: false, trades: t, finalBalance: b, breachFloor: floor };
      }
    }

    const dayEnded =
      t % tpa === 0 ||
      (ds > 0 && dp <= -ds) ||
      (dt > 0 && dp >= dt);

    if (dayEnded) {
      if (ddType === "eod" && b > pk) {
        pk = b;
      }
      if (dp > md) md = dp;
      dp = 0;
    }
  }

  return {
    passed: false,
    busted: false,
    trades: maxTrades,
    finalBalance: b,
    breachFloor: computeSimBreachFloor(bal, pk, dd, ddType, lockFloorAtStart, lockOffset),
  };
}

export function runOptimizerSimulation(
  params: OptimizerParams,
  options: { nSim?: number; rng?: () => number; onProgress?: (progress: number) => void } = {},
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
  } = params;
  const nSim = options.nSim ?? 5000;
  const rng = options.rng ?? Math.random;
  const tpa = Math.max(1, Math.ceil(tpd / Math.max(1, conc)));

  const steps: number[] = [];
  for (let v = smn; v <= smx; v = Math.round((v + sst) * 1e6) / 1e6) {
    steps.push(v);
  }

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

      if (evalRes.busted || !evalRes.passed) {
        bc++;
        continue;
      }

      ep++;
      te += evalRes.trades;
      if (evalRes.trades < me) me = evalRes.trades;

      const remainingTrades = Math.max(1, maxT - evalRes.trades);
      const fundedRes = simulatePhase({
        bal,
        target: tgtP,
        dd,
        ddType,
        lockFloorAtStart,
        lockOffset,
        consistency: 0,
        wr: wr2,
        risk,
        rr: rr2,
        maxTrades: remainingTrades,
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
  options: { nSim?: number; rng?: () => number } = {},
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
  const rng = options.rng ?? Math.random;
  const tpa = Math.max(1, Math.ceil(tpd / Math.max(1, conc)));
  const p1 = r.val;
  const p2s: number[] = [];
  for (let v = smn; v <= smx; v = Math.round((v + sst) * 1e6) / 1e6) {
    if (v !== p1) p2s.push(v);
  }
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

      for (let t = 1; t <= 500; t++) {
        tr++;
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
        const dayEnded = t % tpa === 0 || (ds > 0 && dp <= -ds) || (dt > 0 && dp >= dt);
        if (dayEnded) {
          if (ddType === "eod" && b > pk) pk = b;
          dp = 0;
        }
      }

      if (bu || !pa) continue;
      nf++;
      dp = 0;

      for (let t = 1; t <= 500; t++) {
        tr++;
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
        const dayEnded = t % tpa === 0 || (ds > 0 && dp <= -ds) || (dt > 0 && dp >= dt);
        if (dayEnded) {
          if (ddType === "eod" && b > pk) pk = b;
          dp = 0;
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
