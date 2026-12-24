import { computeSimBreachFloor, type SimDrawdownType } from "./optimizerMath";
import {
  buildHistogram,
  clamp,
  computeDistributionSummary,
  computeProbabilityEstimate,
  createSeededRng,
  DEFAULT_MC_SEED,
  quantile,
  safeFinite,
  type DistributionSummary,
  type HistogramBin,
  type ProbabilityEstimate,
} from "./monteCarloStats";

export type MonteCarloSource = "parametric" | "empirical";
export type MonteCarloSizingMode = "fixed" | "percent";
export type MonteCarloBootstrapMode = "iid" | "block";

export interface MonteCarloInput {
  initialBalance: number;
  profitTarget: number;
  maxDrawdown: number;
  ddType: SimDrawdownType;
  lockFloorAtStart?: boolean;
  lockOffset?: number;
  consistency?: number; // 0..1
  dailyStop?: number;
  dailyTarget?: number;
  tradesPerDay?: number;
  horizonTrades: number;
  runs: number;
  seed?: number;
  source: MonteCarloSource;
  // Parametric
  winRate?: number; // 0..1
  rewardRisk?: number;
  riskAmount?: number;
  sizingMode?: MonteCarloSizingMode;
  riskPercent?: number; // e.g. 1 = 1% of current equity
  // Empirical bootstrap
  historicalPnls?: readonly number[];
  bootstrapMode?: MonteCarloBootstrapMode;
  blockSize?: number;
  // Prop economics
  evalFee?: number;
  activationFee?: number;
  profitSplit?: number; // 0..1, e.g. 0.9
  payoutAmount?: number;
}

export interface FanChartPoint {
  trade: number;
  p5: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
  outerBase: number;
  outerSpan: number;
  innerBase: number;
  innerSpan: number;
  s0?: number;
  s1?: number;
  s2?: number;
  s3?: number;
  s4?: number;
}

export interface MonteCarloOutput {
  runs: number;
  seed: number;
  durationMs: number;
  source: MonteCarloSource;
  bootstrapMode: MonteCarloBootstrapMode;
  sampleSize: number;
  isSmallSample: boolean;
  isEmptySample: boolean;
  mode: "target" | "survival";
  initialBalance: number;
  targetEquity: number | null;
  breachFloorInitial: number | null;
  passRate: ProbabilityEstimate;
  ruinRate: ProbabilityEstimate;
  timeoutRate: ProbabilityEstimate;
  finalEquity: DistributionSummary;
  netPnl: DistributionSummary;
  propNetEv: DistributionSummary;
  maxDrawdownDollar: DistributionSummary;
  maxDrawdownPercent: DistributionSummary;
  longestLosingStreak: DistributionSummary;
  tradesToPass: DistributionSummary | null;
  tradesToBust: DistributionSummary | null;
  fanSeries: FanChartPoint[];
  equityHistogram: HistogramBin[];
  drawdownHistogram: HistogramBin[];
}

export const SMALL_SAMPLE_THRESHOLD = 30;
const MAX_FAN_POINTS = 50;
const SAMPLE_PATH_COUNT = 5;

function buildCheckpoints(horizon: number): number[] {
  if (horizon <= MAX_FAN_POINTS) {
    return Array.from({ length: horizon + 1 }, (_, i) => i);
  }
  const set = new Set<number>([0, horizon]);
  for (let i = 1; i < MAX_FAN_POINTS; i++) {
    set.add(Math.round((i / MAX_FAN_POINTS) * horizon));
  }
  return Array.from(set).sort((a, b) => a - b);
}

export function runMonteCarloSimulation(
  input: MonteCarloInput,
  options: { rng?: () => number } = {},
): MonteCarloOutput {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const bal = Math.max(0, safeFinite(input.initialBalance, 50000));
  const target = Math.max(0, safeFinite(input.profitTarget, 0));
  const dd = Math.max(0, safeFinite(input.maxDrawdown, 0));
  const ddType: SimDrawdownType = input.ddType ?? "trailing";
  const lockFloorAtStart = Boolean(input.lockFloorAtStart);
  const lockOffset = Math.max(0, safeFinite(input.lockOffset ?? 0, 0));
  const consistency = clamp(safeFinite(input.consistency ?? 0, 0), 0, 1);
  const ds = Math.max(0, safeFinite(input.dailyStop ?? 0, 0));
  const dt = Math.max(0, safeFinite(input.dailyTarget ?? 0, 0));
  const tpa = Math.max(1, Math.round(safeFinite(input.tradesPerDay ?? 4, 4)));
  const horizon = Math.round(clamp(safeFinite(input.horizonTrades, 100), 1, 2000));
  const runs = Math.round(clamp(safeFinite(input.runs, 1000), 1, 10000));
  const seed = Math.trunc(safeFinite(input.seed ?? DEFAULT_MC_SEED, DEFAULT_MC_SEED)) || DEFAULT_MC_SEED;
  const rng = options.rng ?? createSeededRng(seed);

  const source: MonteCarloSource = input.source === "empirical" ? "empirical" : "parametric";
  const bootstrapMode: MonteCarloBootstrapMode = input.bootstrapMode === "block" ? "block" : "iid";
  const cleanHistory = (input.historicalPnls ?? []).filter((v) => typeof v === "number" && Number.isFinite(v));
  const sampleSize = cleanHistory.length;
  const isEmptySample = source === "empirical" && sampleSize === 0;
  const isSmallSample = source === "empirical" && sampleSize > 0 && sampleSize < SMALL_SAMPLE_THRESHOLD;
  const mode: "target" | "survival" = target > 0 ? "target" : "survival";

  const wr = clamp(safeFinite(input.winRate ?? 0.5, 0.5), 0, 1);
  const rr = Math.max(0, safeFinite(input.rewardRisk ?? 1.5, 1.5));
  const sizingMode: MonteCarloSizingMode = input.sizingMode === "percent" ? "percent" : "fixed";
  const riskAmount = Math.max(0, safeFinite(input.riskAmount ?? 0, 0));
  const riskPct = clamp(safeFinite(input.riskPercent ?? 1, 1), 0, 100) / 100;
  const blockSize = Math.round(clamp(safeFinite(input.blockSize ?? 3, 3), 2, Math.max(2, Math.min(10, sampleSize || 2))));

  const evalFee = Math.max(0, safeFinite(input.evalFee ?? 0, 0));
  const actFee = Math.max(0, safeFinite(input.activationFee ?? 0, 0));
  const profitSplit = clamp(safeFinite(input.profitSplit ?? 1, 1), 0, 1);
  const payoutAmount = Math.max(0, safeFinite(input.payoutAmount ?? 0, 0));

  const checkpoints = buildCheckpoints(horizon);
  const numCp = checkpoints.length;
  const fanMatrix = Array.from({ length: numCp }, () => new Float64Array(runs));
  const sampleIndices = Array.from(
    { length: Math.min(SAMPLE_PATH_COUNT, runs) },
    (_, i) => Math.min(runs - 1, Math.floor((i * runs) / Math.min(SAMPLE_PATH_COUNT, runs))),
  );

  const finalEquities = new Float64Array(runs);
  const netPnls = new Float64Array(runs);
  const propNetEvs = new Float64Array(runs);
  const maxDdDollars = new Float64Array(runs);
  const maxDdPcts = new Float64Array(runs);
  const maxLossStreaks = new Float64Array(runs);
  const passTradesList: number[] = [];
  const bustTradesList: number[] = [];

  let passCount = 0;
  let ruinCount = 0;
  let timeoutCount = 0;

  for (let r = 0; r < runs; r++) {
    let b = bal;
    let pk = bal;
    let equityPeak = bal;
    let md = 0;
    let dp = 0;
    let tradesToday = 0;
    let curStreak = 0;
    let maxStreak = 0;
    let maxDdD = 0;
    let maxDdP = 0;
    let passed = false;
    let busted = false;
    let nextCp = 1;
    let blockStart = 0;
    let blockOffset = blockSize;

    fanMatrix[0][r] = bal;

    if (!isEmptySample) {
      for (let t = 1; t <= horizon; t++) {
        let pn = 0;
        if (source === "empirical") {
          if (bootstrapMode === "block") {
            if (blockOffset >= blockSize) {
              blockStart = Math.floor(rng() * sampleSize);
              blockOffset = 0;
            }
            pn = cleanHistory[(blockStart + blockOffset) % sampleSize];
            blockOffset++;
          } else {
            pn = cleanHistory[Math.floor(rng() * sampleSize)];
          }
        } else {
          const tradeRisk = sizingMode === "percent" ? Math.max(0, b * riskPct) : riskAmount;
          pn = tradeRisk > 0 ? (rng() < wr ? tradeRisk * rr : -tradeRisk) : 0;
        }

        b += pn;
        dp += pn;
        tradesToday++;

        if (pn < 0) {
          curStreak++;
          if (curStreak > maxStreak) maxStreak = curStreak;
        } else {
          curStreak = 0;
        }

        if (b > equityPeak) equityPeak = b;
        const clampedB = Math.max(0, b);
        const ddDollar = Math.max(0, equityPeak - clampedB);
        if (ddDollar > maxDdD) maxDdD = ddDollar;
        const ddPct = equityPeak > 0 ? Math.min(100, (ddDollar / equityPeak) * 100) : 0;
        if (ddPct > maxDdP) maxDdP = ddPct;

        if (ddType === "trailing" && b > pk) pk = b;

        const floor = dd > 0
          ? computeSimBreachFloor(bal, pk, dd, ddType, lockFloorAtStart, lockOffset)
          : -Infinity;

        if (dd > 0 && b <= floor) {
          busted = true;
          bustTradesList.push(t);
          if (nextCp < numCp && checkpoints[nextCp] === t) {
            fanMatrix[nextCp][r] = clampedB;
            nextCp++;
          }
          break;
        }

        if (target > 0 && b >= bal + target) {
          const cm = Math.max(md, dp);
          if (consistency <= 0 || cm <= (b - bal) * consistency + 1e-9) {
            passed = true;
            passTradesList.push(t);
            if (nextCp < numCp && checkpoints[nextCp] === t) {
              fanMatrix[nextCp][r] = clampedB;
              nextCp++;
            }
            break;
          }
        }

        if (nextCp < numCp && checkpoints[nextCp] === t) {
          fanMatrix[nextCp][r] = clampedB;
          nextCp++;
        }

        const dayEnded =
          tradesToday >= tpa ||
          (ds > 0 && dp <= -ds) ||
          (dt > 0 && dp >= dt);

        if (dayEnded) {
          if (ddType === "eod" && b > pk) pk = b;
          if (dp > md) md = dp;
          dp = 0;
          tradesToday = 0;
        }
      }
    }

    const terminalEquity = Math.max(0, b);
    while (nextCp < numCp) {
      fanMatrix[nextCp][r] = terminalEquity;
      nextCp++;
    }

    if (busted) {
      ruinCount++;
      propNetEvs[r] = -evalFee;
    } else if (target > 0) {
      if (passed) {
        passCount++;
        const grossGain = payoutAmount > 0 ? payoutAmount : Math.max(0, terminalEquity - bal);
        propNetEvs[r] = grossGain * profitSplit - evalFee - actFee;
      } else {
        timeoutCount++;
        propNetEvs[r] = -evalFee;
      }
    } else {
      if (!isEmptySample) passCount++;
      const grossGain = terminalEquity - bal;
      propNetEvs[r] = (grossGain > 0 ? grossGain * profitSplit : grossGain) - evalFee - actFee;
    }

    finalEquities[r] = terminalEquity;
    netPnls[r] = terminalEquity - bal;
    maxDdDollars[r] = maxDdD;
    maxDdPcts[r] = maxDdP;
    maxLossStreaks[r] = maxStreak;
  }

  const fanSeries: FanChartPoint[] = checkpoints.map((trade, cpIdx) => {
    const col = fanMatrix[cpIdx];
    const samples = sampleIndices.map((idx) => col[idx]);
    const sorted = Float64Array.from(col).sort();
    const p5 = quantile(sorted, 0.05);
    const p25 = quantile(sorted, 0.25);
    const p50 = quantile(sorted, 0.5);
    const p75 = quantile(sorted, 0.75);
    const p95 = quantile(sorted, 0.95);
    return {
      trade,
      p5,
      p25,
      p50,
      p75,
      p95,
      outerBase: p5,
      outerSpan: Math.max(0, p95 - p5),
      innerBase: p25,
      innerSpan: Math.max(0, p75 - p25),
      s0: samples[0],
      s1: samples[1],
      s2: samples[2],
      s3: samples[3],
      s4: samples[4],
    };
  });

  const targetEquity = target > 0 ? bal + target : null;
  const breachFloorInitial = dd > 0 ? bal - dd : null;
  const durationMs = Math.max(0, (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0);

  return {
    runs,
    seed,
    durationMs,
    source,
    bootstrapMode,
    sampleSize,
    isSmallSample,
    isEmptySample,
    mode,
    initialBalance: bal,
    targetEquity,
    breachFloorInitial,
    passRate: computeProbabilityEstimate(passCount, runs),
    ruinRate: computeProbabilityEstimate(ruinCount, runs),
    timeoutRate: computeProbabilityEstimate(timeoutCount, runs),
    finalEquity: computeDistributionSummary(finalEquities),
    netPnl: computeDistributionSummary(netPnls),
    propNetEv: computeDistributionSummary(propNetEvs),
    maxDrawdownDollar: computeDistributionSummary(maxDdDollars),
    maxDrawdownPercent: computeDistributionSummary(maxDdPcts),
    longestLosingStreak: computeDistributionSummary(maxLossStreaks),
    tradesToPass: passTradesList.length > 0 ? computeDistributionSummary(passTradesList) : null,
    tradesToBust: bustTradesList.length > 0 ? computeDistributionSummary(bustTradesList) : null,
    fanSeries,
    equityHistogram: buildHistogram(finalEquities, {
      bins: 16,
      referenceThreshold: bal,
      targetThreshold: targetEquity,
    }),
    drawdownHistogram: buildHistogram(maxDdDollars, {
      bins: 14,
      referenceThreshold: dd > 0 ? dd * 0.5 : 0,
      targetThreshold: null,
    }),
  };
}
