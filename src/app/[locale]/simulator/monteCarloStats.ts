/**
 * Pure statistical and PRNG primitives for the Monte Carlo simulator.
 * Zero React/DOM dependencies.
 */

export const DEFAULT_MC_SEED = 20261223;
const Z_95 = 1.959963984540054;

export function safeFinite(value: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function clamp(value: number, min: number, max: number): number {
  const v = safeFinite(value, min);
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

/**
 * Mulberry32 deterministic 32-bit PRNG returning uniform floats in [0, 1).
 */
export function createSeededRng(seed: number): () => number {
  let state = (Math.trunc(safeFinite(seed, DEFAULT_MC_SEED)) >>> 0) || DEFAULT_MC_SEED;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic non-zero seed advancement for "Run Again / New Seed". */
export function nextSeed(current: number): number {
  const s = (Math.trunc(safeFinite(current, DEFAULT_MC_SEED)) >>> 0) || DEFAULT_MC_SEED;
  const next = (Math.imul(1664525, s) + 1013904223) >>> 0;
  return next === 0 ? 1 : next;
}

/**
 * Exact linear-interpolation quantile (Hyndman & Fan Type 7 — R/NumPy default).
 * Expects `sorted` ascending. Never uses off-by-one `Math.floor(n * p)`.
 */
export function quantile(sorted: ArrayLike<number>, p: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  if (n === 1) return sorted[0];
  const prob = clamp(p, 0, 1);
  const pos = prob * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  const frac = pos - lo;
  return sorted[lo] + frac * (sorted[hi] - sorted[lo]);
}

export interface DistributionSummary {
  mean: number;
  p5: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
  min: number;
  max: number;
}

export function computeDistributionSummary(values: ArrayLike<number>): DistributionSummary {
  const n = values.length;
  if (n === 0) {
    return { mean: 0, p5: 0, p25: 0, p50: 0, p75: 0, p95: 0, min: 0, max: 0 };
  }
  const sorted = Float64Array.from(values).sort();
  let sum = 0;
  for (let i = 0; i < n; i++) sum += sorted[i];
  return {
    mean: sum / n,
    p5: quantile(sorted, 0.05),
    p25: quantile(sorted, 0.25),
    p50: quantile(sorted, 0.5),
    p75: quantile(sorted, 0.75),
    p95: quantile(sorted, 0.95),
    min: sorted[0],
    max: sorted[n - 1],
  };
}

export interface ProbabilityEstimate {
  hits: number;
  runs: number;
  probability: number;
  percent: number;
  mcse: number;
  mcsePercent: number;
  ci95LowPercent: number;
  ci95HighPercent: number;
}

/**
 * Binomial probability with Monte Carlo Standard Error `sqrt(p*(1-p)/N)`
 * and Wilson 95% confidence interval (well-behaved near p=0 and p=1).
 */
export function computeProbabilityEstimate(hits: number, runs: number): ProbabilityEstimate {
  if (!Number.isFinite(runs) || runs <= 0) {
    return { hits: 0, runs: 0, probability: 0, percent: 0, mcse: 0, mcsePercent: 0, ci95LowPercent: 0, ci95HighPercent: 0 };
  }
  const safeHits = clamp(Math.round(hits), 0, runs);
  const p = safeHits / runs;
  const mcse = Math.sqrt((p * (1 - p)) / runs);
  const z2 = Z_95 * Z_95;
  const denom = 1 + z2 / runs;
  const center = (p + z2 / (2 * runs)) / denom;
  const half = (Z_95 * Math.sqrt((p * (1 - p)) / runs + z2 / (4 * runs * runs))) / denom;
  return {
    hits: safeHits,
    runs,
    probability: p,
    percent: p * 100,
    mcse,
    mcsePercent: mcse * 100,
    ci95LowPercent: clamp(center - half, 0, 1) * 100,
    ci95HighPercent: clamp(center + half, 0, 1) * 100,
  };
}

export type HistogramZone = "loss" | "profit" | "target";

export interface HistogramBin {
  x0: number;
  x1: number;
  midpoint: number;
  count: number;
  percent: number;
  zone: HistogramZone;
}

export function buildHistogram(
  values: ArrayLike<number>,
  options: { bins?: number; referenceThreshold?: number; targetThreshold?: number | null } = {},
): HistogramBin[] {
  const n = values.length;
  if (n === 0) return [];
  const ref = safeFinite(options.referenceThreshold ?? 0, 0);
  const tgt = options.targetThreshold != null && Number.isFinite(options.targetThreshold) ? options.targetThreshold : null;

  let min = values[0];
  let max = values[0];
  for (let i = 1; i < n; i++) {
    if (values[i] < min) min = values[i];
    if (values[i] > max) max = values[i];
  }

  const classify = (mid: number): HistogramZone => {
    if (tgt !== null && mid >= tgt) return "target";
    return mid < ref ? "loss" : "profit";
  };

  if (max - min <= 1e-9) {
    return [{ x0: min, x1: max, midpoint: min, count: n, percent: 100, zone: classify(min) }];
  }

  const binCount = Math.round(clamp(options.bins ?? 16, 4, 24));
  const width = (max - min) / binCount;
  const counts = new Int32Array(binCount);
  for (let i = 0; i < n; i++) {
    const idx = Math.min(binCount - 1, Math.max(0, Math.floor((values[i] - min) / width)));
    counts[idx]++;
  }

  const out: HistogramBin[] = [];
  for (let i = 0; i < binCount; i++) {
    const x0 = min + i * width;
    const x1 = i === binCount - 1 ? max : x0 + width;
    const midpoint = (x0 + x1) / 2;
    out.push({ x0, x1, midpoint, count: counts[i], percent: (counts[i] / n) * 100, zone: classify(midpoint) });
  }
  return out;
}
