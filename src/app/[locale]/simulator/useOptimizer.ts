'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { FIRM_TEMPLATES, type FirmTemplate } from '@/lib/firmTemplates';
import { calculateBiz as calculateBizPure, computeSimBreachFloor, type SimDrawdownType } from './optimizerMath';
import { createSeededRng, DEFAULT_MC_SEED } from './monteCarloStats';
import { runMonteCarloSimulation, type MonteCarloInput, type MonteCarloOutput } from './monteCarloEngine';

export interface SimResult {
  val: number;
  eval_rate: number;
  payout_rate: number;
  bust_rate: number;
  timeout_rate: number;
  eval_avg: number;
  eval_min: number | string;
  payout_avg: number;
  payout_min: number | string;
  ev: number;
}

export interface BizResult {
  setupEvals: number;
  setupCost: number;
  en: number;
  fs: number;
  np: number;
  fd: number;
  ex: number;
  rv: number;
  pr2: number;
  roi: number;
  breakeven: number;
  costFunded: number;
  multiplier: number;
  annual: number;
}

export interface StratRow {
  p2: number;
  sv: number;
  pr: number;
  at: number;
}

export interface AnalysisRow {
  r: SimResult;
  setupEvals: number;
  setupCost: number;
  pr2: number;
  annual: number;
}

export interface WorkflowSlot {
  bal: number;
  peak: number;
  pnl: number;
  phase: string;
  busts: number;
  payouts: number;
}

/** Log text is built at render time so money follows the current Privacy Mode. */
export type WorkflowLine = (money: (value: number) => string) => string;

export interface WorkflowSummary {
  days: number;
  evalPassCount: number;
  totBust: number;
  totPayout: number;
  fundedEnd: number;
  conc: number;
  psize: number;
  logRows: { day: number; blocks: WorkflowLine[][] }[];
}

export interface PayoutRule {
  tp: number;
  ps: number;
  fc: number;
  md: number;
}

export interface Preset {
  b: number;
  te: number;
  dd: number;
  dt: SimDrawdownType;
  ec: number;
  lockFloorAtStart: boolean;
  lockOffset: number;
  evalFee?: number;
  dailyStop?: number;
  payoutRule?: Record<string, PayoutRule>;
}

function templateToSimDdType(mode?: FirmTemplate["rules"]["drawdownMode"]): SimDrawdownType {
  if (mode === "Static") return "static";
  if (mode === "End of Day") return "eod";
  return "trailing";
}

function presetFromTemplate(tpl: FirmTemplate): Preset {
  const lockMode = tpl.rules.trailingLockMode ?? "none";
  const sim = tpl.simulator;
  const standardRule: PayoutRule | undefined = sim
    ? { tp: sim.payoutTarget, ps: sim.payoutSize, fc: 0, md: sim.minDays }
    : undefined;
  const consistencyRule: PayoutRule | undefined = sim
    ? {
        tp: sim.consistencyPayoutTarget ?? sim.payoutTarget,
        ps: sim.consistencyPayoutSize ?? sim.payoutSize,
        fc: sim.consistencyPercent ?? tpl.rules.consistencyPercent ?? 0,
        md: sim.consistencyMinDays ?? sim.minDays,
      }
    : undefined;
  return {
    b: tpl.initialBalance,
    te: tpl.rules.profitTarget ?? 0,
    dd: tpl.rules.trailingMaxDrawdown,
    dt: templateToSimDdType(tpl.rules.drawdownMode),
    ec: tpl.rules.consistencyPercent ?? 0,
    lockFloorAtStart: lockMode !== "none",
    lockOffset: lockMode === "starting_balance_plus" ? (tpl.rules.trailingLockOffset ?? 100) : 0,
    evalFee: sim?.evalFee,
    dailyStop: tpl.rules.maxDailyLoss ?? 0,
    payoutRule: standardRule && consistencyRule ? { standard: standardRule, consistency: consistencyRule } : undefined,
  };
}

const TEMPLATE_PRESETS: Record<string, Preset> = Object.fromEntries(
  FIRM_TEMPLATES.filter((t) => t.id !== "custom").map((t) => [t.id, presetFromTemplate(t)]),
);

export interface PresetGroupOption {
  value: string;
  label: string;
}

export interface PresetGroup {
  labelKey: 'fund.groupVest' | 'fund.groupTopstep' | 'fund.groupBulenox' | 'fund.groupApex' | 'fund.groupOther';
  options: PresetGroupOption[];
}

export const SIMULATOR_PRESET_GROUPS: PresetGroup[] = [
  {
    labelKey: 'fund.groupVest',
    options: [
      { value: 'vest_1step_5k', label: 'Vest 1-Step $5K' },
      { value: 'vest_1step_25k', label: 'Vest 1-Step $25K' },
      { value: 'vest_instant_25k', label: 'Vest Instant $25K' },
    ],
  },
  {
    labelKey: 'fund.groupTopstep',
    options: [
      { value: 'topstep_50k', label: 'Topstep $50K' },
      { value: 'topstep_100k', label: 'Topstep $100K' },
      { value: 'topstep150', label: 'Topstep $150K' },
    ],
  },
  {
    labelKey: 'fund.groupBulenox',
    options: [
      { value: 'bulenox_opt1_50k', label: 'Bulenox Option 1 $50K' },
      { value: 'bulenox_opt2_50k', label: 'Bulenox Option 2 $50K (EOD)' },
      { value: 'blx100', label: 'Bulenox $100K' },
    ],
  },
  {
    labelKey: 'fund.groupApex',
    options: [
      { value: 'apex_50k_eod', label: 'Apex $50K (EOD)' },
      { value: 'apex_50k_intraday', label: 'Apex $50K (Intraday)' },
    ],
  },
  {
    labelKey: 'fund.groupOther',
    options: [
      { value: 'ftmo_100k', label: 'FTMO $100K' },
      { value: 'fundednext_stellar_1step', label: 'FundedNext Stellar 1-Step $50K' },
      { value: 'fundingpips_50k', label: 'FundingPips $50K' },
    ],
  },
];

export const PRESETS: Record<string, Preset> = {
  ...TEMPLATE_PRESETS,
  // Legacy aliases kept for backwards compatibility
  topstep50: TEMPLATE_PRESETS.topstep_50k,
  topstep100: TEMPLATE_PRESETS.topstep_100k,
  topstep150: {
    b: 150000, te: 9000, dd: 4500, dt: 'eod', ec: 50, lockFloorAtStart: true, lockOffset: 0, evalFee: 149, dailyStop: 3000,
    payoutRule: { standard: { tp: 5000, ps: 5000, fc: 0, md: 5 }, consistency: { tp: 6000, ps: 6000, fc: 40, md: 3 } }
  },
  blx50: TEMPLATE_PRESETS.bulenox_opt1_50k,
  blx100: {
    b: 100000, te: 6000, dd: 3000, dt: 'trailing', ec: 40, lockFloorAtStart: true, lockOffset: 100, evalFee: 145, dailyStop: 0,
    payoutRule: { standard: { tp: 3000, ps: 3000, fc: 0, md: 10 }, consistency: { tp: 4000, ps: 4000, fc: 40, md: 10 } }
  }
};

export interface OptimizerParams {
  bal: number; tgtE: number; tgtP: number; dd: number;
  ddType?: SimDrawdownType;
  lockFloorAtStart?: boolean;
  lockOffset?: number;
  ec: number;
  wr: number; rrv: number; dRisk: number; maxT: number; ds: number; dt: number;
  tpd: number; conc: number; sv: string; smn: number; smx: number; sst: number;
  fundedConsistency?: number;
  seed?: number;
  nSim?: number;
}

export interface BizParams {
  tpd: number; conc: number; fee: number; psize: number; minD: number; pending: number;
  activationFee?: number; profitSplit?: number;
}

export function useOptimizer() {
  const tLog = useTranslations('Simulator.workflow');
  const [isCalculating, setIsCalculating] = useState(false);
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState<SimResult[]>([]);
  const [bestIndex, setBestIndex] = useState(-1);
  // Sweep variable the current results were computed with (the select may change afterwards).
  const [resultsSweep, setResultsSweep] = useState('risk');
  const cachedResults = useRef<SimResult[]>([]);
  const workerRef = useRef<Worker | null>(null);

  useEffect(() => {
    workerRef.current = new Worker(new URL('./optimizer.worker.ts', import.meta.url));
    return () => {
      workerRef.current?.terminate();
    };
  }, []);

  const runOptimizer = useCallback((params: OptimizerParams) => {
    return new Promise<{ resArr: SimResult[], bi: number }>((resolve) => {
      setIsCalculating(true);
      setProgress(0);
      
      const msgId = Date.now().toString();
      
      const handleMessage = (e: MessageEvent) => {
        if (e.data.msgId !== msgId) return;
        
        if (e.data.type === 'PROGRESS') {
          setProgress(e.data.progress);
        } else if (e.data.type === 'DONE') {
          workerRef.current?.removeEventListener('message', handleMessage);
          const { results: resArr, bestIndex: bi } = e.data;
          
          setIsCalculating(false);
          setResults(resArr);
          setResultsSweep(params.sv);
          cachedResults.current = resArr;
          setBestIndex(bi);
          
          resolve({ resArr, bi });
        }
      };
      
      workerRef.current?.addEventListener('message', handleMessage);
      workerRef.current?.postMessage({ type: 'RUN_OPTIMIZER', payload: params, msgId });
    });
  }, []);

  const calculateBiz = useCallback(
    (er: number, pr: number, ap: number, bizParams: BizParams): BizResult => calculateBizPure(er, pr, ap, bizParams),
    [],
  );

  const [monteCarlo, setMonteCarlo] = useState<MonteCarloOutput | null>(null);
  const [isSimulating, setIsSimulating] = useState(false);
  const mcRequest = useRef(0);

  // Only the newest request may publish; older worker replies are dropped.
  const runMonteCarlo = useCallback((input: MonteCarloInput) => {
    const msgId = `mc_${++mcRequest.current}`;
    const worker = workerRef.current;
    if (!worker) {
      setMonteCarlo(runMonteCarloSimulation(input));
      return;
    }
    setIsSimulating(true);
    const handleMessage = (e: MessageEvent) => {
      if (e.data.msgId !== msgId) return;
      worker.removeEventListener('message', handleMessage);
      if (msgId !== `mc_${mcRequest.current}`) return;
      setMonteCarlo(e.data.output);
      setIsSimulating(false);
    };
    worker.addEventListener('message', handleMessage);
    worker.postMessage({ type: 'RUN_MONTE_CARLO', payload: input, msgId });
  }, []);

  const getStratified = useCallback((
    r: SimResult,
    params: OptimizerParams
  ): Promise<StratRow[]> => {
    return new Promise(resolve => {
      const msgId = Date.now().toString() + "_strat";
      const handleMessage = (e: MessageEvent) => {
        if (e.data.msgId !== msgId) return;
        if (e.data.type === 'STRATIFIED_DONE') {
          workerRef.current?.removeEventListener('message', handleMessage);
          resolve(e.data.results);
        }
      };
      workerRef.current?.addEventListener('message', handleMessage);
      workerRef.current?.postMessage({ type: 'GET_STRATIFIED', payload: { r, params }, msgId });
    });
  }, []);

  const renderWorkflow = useCallback((
    risk: number,
    params: OptimizerParams,
    bizParams: BizParams
  ): WorkflowSummary => {
    const { bal: bal0, dd, ddType = 'trailing', lockFloorAtStart = false, lockOffset = 0, tgtP: tgt, wr, rrv, ds, dt, seed = DEFAULT_MC_SEED } = params;
    const rng = createSeededRng(seed);
    const { tpd: total_tpd, conc, psize, pending } = bizParams;
    const tpa = Math.max(1, Math.ceil(total_tpd / conc));
    const win = risk * rrv;

    const slots: WorkflowSlot[] = [];
    for (let i = 0; i < conc; i++) slots.push({ bal: bal0, peak: bal0, pnl: 0, phase: 'FUNDED', busts: 0, payouts: 0 });
    let pendingPool = pending;
    let evalPassCount = 0;

    let evalPassRate = 0.5;
    if (cachedResults.current.length) {
      const hit = cachedResults.current.find(r => r.val === risk);
      if (hit) evalPassRate = hit.eval_rate / 100;
    }

    const logRows: WorkflowSummary['logRows'] = [];
    const MAX_DAYS = 20;

    for (let day = 1; day <= MAX_DAYS; day++) {
      let dayActive = false;
      const dayBlocks: WorkflowLine[][] = [];
      slots.forEach((s, i) => {
        if (s.phase === 'DONE') return;
        dayActive = true;
        const lines: WorkflowLine[] = [];
        let dayBustedOrPaid = false;
        s.pnl = 0;
        for (let t = 0; t < tpa; t++) {
          const isWin = rng() < wr;
          const pnl = isWin ? win : -risk;
          s.bal += pnl; s.pnl += pnl;
          if (ddType === 'trailing') s.peak = Math.max(s.peak, s.bal);
          const { phase, bal } = s;
          lines.push((money) => tLog('tradeLog', {
            id: i + 1, phase, tradeNum: t + 1,
            result: isWin ? tLog('winText', { amount: money(win) }) : tLog('lossText', { amount: money(risk) }),
            balance: money(bal),
          }));
          const floor = computeSimBreachFloor(bal0, s.peak, dd, ddType, lockFloorAtStart, lockOffset);
          if (s.bal <= floor) {
            s.busts++;
            let src = '';
            let hasPending = false;
            if (pendingPool > 0) { pendingPool--; src = tLog('bustPending', { left: pendingPool }); hasPending = true; }
            else { src = tLog('bustNoPending'); }
            if (evalPassRate > 0) {
              for (let k = 0; k < 6; k++) {
                if (rng() < evalPassRate) { pendingPool++; evalPassCount++; break; }
              }
            }
            lines.push(() => tLog('bustLog', { id: i + 1, src }));
            const left = pendingPool;
            if (hasPending) lines.push(() => tLog('evalPassLog', { left }));
            s.bal = bal0; s.peak = bal0; s.pnl = 0;
            dayBustedOrPaid = true;
            break;
          }
          if (tgt > 0 && s.bal >= bal0 + tgt) {
            s.payouts++;
            lines.push((money) => tLog('fundedTarget', { id: i + 1, amount: money(psize) }));
            s.bal = bal0; s.peak = bal0; s.pnl = 0;
            dayBustedOrPaid = true;
            break;
          }
          if (ds > 0 && s.pnl <= -ds) { lines.push((money) => tLog('dailyStop', { id: i + 1, amount: money(ds) })); break; }
          if (dt > 0 && s.pnl >= dt) { lines.push((money) => tLog('dailyTarget', { id: i + 1, amount: money(dt) })); break; }
        }
        if (!dayBustedOrPaid && ddType === 'eod') {
          s.peak = Math.max(s.peak, s.bal);
        }
        dayBlocks.push(lines);
      });
      if (!dayActive) break;
      logRows.push({ day, blocks: dayBlocks });
    }

    const totBust = slots.reduce((a, s) => a + s.busts, 0);
    const totPayout = slots.reduce((a, s) => a + s.payouts, 0);
    const fundedEnd = slots.filter(s => s.phase === 'FUNDED').length;

    return { days: logRows.length, evalPassCount, totBust, totPayout, fundedEnd, conc, psize, logRows };
  }, [tLog]);

  return {
    isCalculating, progress, results, resultsSweep, bestIndex,
    monteCarlo, isSimulating, runMonteCarlo,
    runOptimizer, calculateBiz, getStratified, renderWorkflow,
    setBestIndex
  };
}
