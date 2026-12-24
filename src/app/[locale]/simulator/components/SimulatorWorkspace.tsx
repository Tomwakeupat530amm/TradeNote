'use client';

import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { winRate as statsWinRate } from '@/lib/stats';
import { useFormat } from '@/lib/useFormat';
import { Chart, registerables } from 'chart.js';
import styles from '../simulator.module.css';
import {
  useOptimizer,
  PRESETS,
  SIMULATOR_PRESET_GROUPS,
  type OptimizerParams,
  type BizParams,
  type SimResult,
  type StratRow,
  type AnalysisRow,
  type WorkflowSummary,
} from '../useOptimizer';
import type { SimDrawdownType } from '../optimizerMath';
import { DEFAULT_MC_SEED, nextSeed } from '../monteCarloStats';
import type { MonteCarloInput, MonteCarloSizingMode, MonteCarloSource } from '../monteCarloEngine';
import { MonteCarloPanel } from './MonteCarloPanel';
import { DEFAULT_TRAILING_LOCK_OFFSET } from '@/lib/propRisk';
import { GuideModal } from './GuideModal';
import { KPIGrid } from './KPIGrid';
import { ResultsTable } from './ResultsTable';
import { StratifiedTable } from './StratifiedTable';
import { AnalysisTable } from './AnalysisTable';
import { WorkflowViewer } from './WorkflowViewer';
import { getActiveAccounts, useAccountStore } from '@/store/useAccountStore';
import { useTradeStore } from '@/store/useTradeStore';
import { TradesLoadBanner, useHistoryReady } from '@/components/TradesLoadBanner';
import { RefreshCw, Sparkles } from 'lucide-react';
import { toast } from 'sonner';

Chart.register(...registerables);

export function SimulatorWorkspace() {
  const t = useTranslations('Simulator');
  const fmtMoney = useFormat();
  const { accounts, activeAccountId } = useAccountStore();
  const { trades } = useTradeStore();
  // P6 B4: simulator runs only on the full history of the active account.
  const historyReady = useHistoryReady();
  const activeAccount = accounts.find(a => a.id === activeAccountId) || getActiveAccounts(accounts)[0] || accounts[0];
  const accountTrades = useMemo(() => trades.filter(t => t.accountId === activeAccountId), [trades, activeAccountId]);

  // ── Fund Rules ──
  const [preset, setPreset] = useState('topstep_50k');
  const [balance, setBalance] = useState(50000);
  const [evalTarget, setEvalTarget] = useState(3000);
  const [payoutTarget, setPayoutTarget] = useState(3000);
  const [evalConsistency, setEvalConsistency] = useState(50);
  const [maxDrawdown, setMaxDrawdown] = useState(2000);
  const [ddType, setDdType] = useState<SimDrawdownType>('eod');
  const [lockFloorAtStart, setLockFloorAtStart] = useState(true);
  const [lockOffset, setLockOffset] = useState(0);
  const [payoutRule, setPayoutRule] = useState('standard');

  // ── Strategy ──
  const [winrate, setWinrate] = useState(50);
  const [rr, setRr] = useState(1.5);
  const [maxTrades, setMaxTrades] = useState(500);
  const [dailyStop, setDailyStop] = useState(1000);
  const [dailyTarget, setDailyTarget] = useState(1500);
  const [riskValue, setRiskValue] = useState(500);
  const [sizingMode, setSizingMode] = useState<MonteCarloSizingMode>('fixed');
  // Sweep and workflow use fixed dollars; % mode converts on the starting balance.
  const riskDollar = sizingMode === 'percent' ? balance * riskValue / 100 : riskValue;

  // ── Monte Carlo ──
  const [runs, setRuns] = useState(1000);
  const [seed, setSeed] = useState(DEFAULT_MC_SEED);
  const [source, setSource] = useState<MonteCarloSource>('parametric');
  const [useBlocks, setUseBlocks] = useState(false);

  // ── Sync from Active Account ──
  const handleSyncFromAccount = () => {
    if (!activeAccount) {
      toast.error(t('toast_no_account'));
      return;
    }
    const syncAccountRules = () => {
      if (activeAccount.initialBalance) setBalance(activeAccount.initialBalance);
      if (activeAccount.rules?.trailingMaxDrawdown) setMaxDrawdown(activeAccount.rules.trailingMaxDrawdown);
      if (activeAccount.rules?.profitTarget !== undefined) setEvalTarget(activeAccount.rules.profitTarget);
      const dailyLoss = activeAccount.rules?.maxDailyLoss;
      if (dailyLoss !== undefined) {
        setDailyStop(
          activeAccount.rules?.maxDailyLossType === '%'
            ? (activeAccount.initialBalance || balance) * dailyLoss / 100
            : dailyLoss,
        );
      }
      if (activeAccount.rules?.consistencyPercent !== undefined) setEvalConsistency(activeAccount.rules.consistencyPercent);
      const mode = activeAccount.rules?.drawdownMode;
      setDdType(mode === 'Static' ? 'static' : mode === 'End of Day' ? 'eod' : 'trailing');
      const lockMode = activeAccount.rules?.trailingLockMode ?? 'none';
      setLockFloorAtStart(mode !== 'Static' && lockMode !== 'none');
      setLockOffset(
        lockMode === 'starting_balance_plus'
          ? (activeAccount.rules?.trailingLockOffset ?? DEFAULT_TRAILING_LOCK_OFFSET)
          : 0,
      );
    };

    if (accountTrades.length === 0) {
      toast.info(t('toast_no_trades', { name: activeAccount.name }));
      syncAccountRules();
      return;
    }

    const wins = accountTrades.filter(t => t.pnl > 0);
    const losses = accountTrades.filter(t => t.pnl < 0);
    // P7 (winrate-display-sweep): single win rate from @/lib/stats (break-even excluded).
    const actualWinrate = Math.round(statsWinRate(accountTrades));

    const totalWinPnl = wins.reduce((s, t) => s + t.pnl, 0);
    const totalLossPnl = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));
    const avgWin = wins.length > 0 ? totalWinPnl / wins.length : 0;
    const avgLoss = losses.length > 0 ? totalLossPnl / losses.length : 0;

    let calculatedRR = 1.5;
    if (avgLoss > 0 && avgWin > 0) {
      calculatedRR = Number((avgWin / avgLoss).toFixed(2));
    }

    setWinrate(actualWinrate);
    setRr(calculatedRR);
    syncAccountRules();

    toast.success(
      t('toast_sync_success', {
        name: activeAccount.name,
        winrate: actualWinrate,
        rr: calculatedRR,
        count: accountTrades.length,
      })
    );
  };

  // ── Sweep ──
  const [sweepVar, setSweepVar] = useState('risk');
  const [sweepMin, setSweepMin] = useState(100);
  const [sweepMax, setSweepMax] = useState(1000);
  const [sweepStep, setSweepStep] = useState(100);
  const [chartType, setChartType] = useState<'area' | 'bar'>('area');

  // ── Business ──
  const [tpd, setTpd] = useState(20);
  const [concurrent, setConcurrent] = useState(5);
  const [pending, setPending] = useState(5);
  const [evalFee, setEvalFee] = useState(85);
  const [actFee, setActFee] = useState(0);
  const [profitSplit, setProfitSplit] = useState(90);
  const [payoutSize, setPayoutSize] = useState(2000);
  const [minDays, setMinDays] = useState(5);

  // ── Results ──
  const [kpiResult, setKpiResult] = useState<SimResult | null>(null);
  const [selectedRow, setSelectedRow] = useState(-1);
  const [stratRows, setStratRows] = useState<StratRow[]>([]);
  const [stratVisible, setStratVisible] = useState(false);
  const [analysisRows, setAnalysisRows] = useState<AnalysisRow[]>([]);
  const [workflow, setWorkflow] = useState<WorkflowSummary | null>(null);
  const [workflowRisk, setWorkflowRisk] = useState(0);
  const [guideOpen, setGuideOpen] = useState(false);
  const [isStratLoading, setIsStratLoading] = useState(false);

  const chartRef = useRef<HTMLCanvasElement>(null);
  const chartInstance = useRef<Chart | null>(null);

  const { isCalculating, progress, results, resultsSweep, bestIndex, monteCarlo, isSimulating, runMonteCarlo, runOptimizer, calculateBiz, getStratified, renderWorkflow } = useOptimizer();

  // ── Biz params helper ──
  const getBizParams = useCallback((): BizParams => ({
    tpd, conc: concurrent, fee: evalFee, psize: payoutSize, minD: minDays, pending,
    activationFee: actFee, profitSplit: profitSplit / 100,
  }), [tpd, concurrent, evalFee, payoutSize, minDays, pending, actFee, profitSplit]);

  // ── Load preset ──
  const loadPreset = useCallback((v: string) => {
    const p = PRESETS[v];
    if (!p) return;
    setBalance(p.b);
    setEvalTarget(p.te);
    setMaxDrawdown(p.dd);
    setSizingMode('fixed');
    setRiskValue(Math.round(p.dd * 0.25));
    setDdType(p.dt);
    setLockFloorAtStart(p.lockFloorAtStart);
    setLockOffset(p.lockOffset);
    setEvalConsistency(p.ec);
    if (p.evalFee !== undefined) setEvalFee(p.evalFee);
    if (p.dailyStop !== undefined) setDailyStop(p.dailyStop);
    const rule = p.payoutRule?.[payoutRule];
    if (rule) {
      setPayoutTarget(rule.tp);
      setPayoutSize(rule.ps);
      setMinDays(rule.md);
    }
  }, [payoutRule]);

  const updatePayoutRule = useCallback((rule: string) => {
    const p = PRESETS[preset];
    if (p?.payoutRule?.[rule]) {
      const r = p.payoutRule[rule];
      setPayoutTarget(r.tp);
      setPayoutSize(r.ps);
      setMinDays(r.md);
    }
  }, [preset]);

  const updateSweep = useCallback((v: string) => {
    if (v === 'wr') { setSweepMin(30); setSweepMax(80); setSweepStep(5); }
    else if (v === 'rr') { setSweepMin(0.3); setSweepMax(3.0); setSweepStep(0.2); }
    else { setSweepMin(100); setSweepMax(1000); setSweepStep(100); }
  }, []);

  // Risk sweep values are dollars, so they follow Privacy Mode; winrate and R:R do not.
  const formatSweep = useCallback(
    (value: number) => (resultsSweep === 'risk' ? fmtMoney.money(value, { decimals: 0 }) : String(value)),
    [resultsSweep, fmtMoney],
  );

  // ── Chart ──
  const drawChart = useCallback((res: SimResult[], type: 'area' | 'bar' = 'area') => {
    if (!chartRef.current) return;
    if (chartInstance.current) chartInstance.current.destroy();
    const isArea = type === 'area';
    chartInstance.current = new Chart(chartRef.current, {
      type: isArea ? 'line' : 'bar',
      data: {
        labels: res.map(r => formatSweep(r.val)),
        datasets: [
          { label: t('charts.legendEvalPass'), data: res.map(r => r.eval_rate), backgroundColor: isArea ? 'rgba(212,175,55,0.7)' : 'rgba(212,175,55,1)', borderColor: 'rgba(212,175,55,1)', borderWidth: 2, tension: isArea ? 0.3 : 0, fill: isArea },
          { label: t('charts.legendPayoutPass'), data: res.map(r => r.payout_rate), backgroundColor: isArea ? 'rgba(63,185,80,0.7)' : 'rgba(63,185,80,1)', borderColor: 'rgba(63,185,80,1)', borderWidth: 2, tension: isArea ? 0.3 : 0, fill: isArea },
          { label: t('charts.legendBustRate'), data: res.map(r => r.bust_rate), backgroundColor: isArea ? 'rgba(248,81,73,0.7)' : 'rgba(248,81,73,1)', borderColor: 'rgba(248,81,73,1)', borderWidth: 2, tension: isArea ? 0.3 : 0, fill: isArea },
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { position: 'top', labels: { color: '#8B949E' } } },
        scales: {
          x: { grid: { color: 'rgba(48,54,61,0.5)' }, ticks: { color: '#8B949E' } },
          y: { grid: { color: 'rgba(48,54,61,0.5)' }, ticks: { color: '#8B949E' }, max: 100 }
        }
      }
    });
  }, [t, formatSweep]);

  // Redraws on new results, chart type, or a Privacy Mode toggle.
  useEffect(() => {
    if (results.length) drawChart(results, chartType);
  }, [results, chartType, drawChart]);

  // ── Cleanup Chart.js on unmount to prevent memory leak ──
  useEffect(() => {
    return () => {
      if (chartInstance.current) {
        chartInstance.current.destroy();
      }
    };
  }, []);

  // ── Biz display ──
  const bizResult = kpiResult
    ? calculateBiz(kpiResult.eval_rate / 100, kpiResult.payout_rate / 100, kpiResult.payout_avg, getBizParams())
    : null;

  // ── Run ──
  const handleRun = async () => {
    const params = getParams();
    const { resArr, bi } = await runOptimizer(params);

    if (bi !== -1 && resArr[bi]) {
      const best = resArr[bi];
      setKpiResult(best);
      setSelectedRow(bi);
      buildAnalysis(resArr);
      await handleStratified(best, params);
    } else {
      buildAnalysis(resArr);
    }
  };

  const buildAnalysis = (resArr: SimResult[]) => {
    const bp = getBizParams();
    const rows: AnalysisRow[] = resArr.map(r => {
      const er = r.eval_rate / 100;
      const { setupEvals, setupCost, pr2, annual } = calculateBiz(er, r.payout_rate / 100, r.payout_avg, bp);
      return { r, setupEvals, setupCost, pr2, annual };
    }).sort((a, b) => b.pr2 - a.pr2);
    setAnalysisRows(rows);
    if (rows.length) {
      handleWorkflow(rows[0].r.val);
    }
  };

  const getParams = (): OptimizerParams => ({
    bal: balance, tgtE: evalTarget, tgtP: payoutTarget, dd: maxDrawdown,
    ddType,
    lockFloorAtStart: ddType !== 'static' && lockFloorAtStart,
    lockOffset: ddType !== 'static' && lockFloorAtStart ? lockOffset : 0,
    ec: evalConsistency / 100, wr: winrate / 100, rrv: rr, dRisk: riskDollar,
    fundedConsistency: payoutRule === 'consistency' ? (PRESETS[preset]?.payoutRule?.consistency?.fc ?? 0) / 100 : 0,
    seed,
    maxT: maxTrades, ds: dailyStop, dt: dailyTarget,
    tpd, conc: concurrent, sv: sweepVar, smn: sweepMin, smx: sweepMax, sst: sweepStep
  });

  const handleStratified = async (r: SimResult, params?: OptimizerParams) => {
    setIsStratLoading(true);
    setStratVisible(true);
    const p = params ?? getParams();
    const rows = await getStratified(r, p);
    setStratRows(rows);
    setIsStratLoading(false);
  };

  const handleRowClick = async (r: SimResult, idx: number) => {
    setSelectedRow(idx);
    setKpiResult(r);
    await handleStratified(r);
  };

  const handleStratDblClick = (stratRow: StratRow, parentR: SimResult) => {
    const evalPassRate = parentR.eval_rate / 100;
    const combined = evalPassRate * (stratRow.sv / 100);
    const synth: SimResult = {
      ...parentR,
      payout_rate: combined * 100,
      bust_rate: 100 - combined * 100,
      timeout_rate: 0,
      payout_avg: stratRow.at,
      payout_min: stratRow.at,
    };
    setKpiResult(synth);
  };

  const riskOf = (value: number) => (sweepVar === 'risk' ? value : riskDollar);

  const handleWorkflow = (value: number) => {
    const risk = riskOf(value);
    const wf = renderWorkflow(risk, getParams(), getBizParams());
    setWorkflow(wf);
    setWorkflowRisk(risk);
  };

  // ── Monte Carlo input (re-simulates, debounced, whenever it changes) ──
  const historicalPnls = useMemo(
    () => [...accountTrades].sort((a, b) => String(a.date).localeCompare(String(b.date))).map(tr => tr.pnl),
    [accountTrades],
  );
  const mcInput = useMemo<MonteCarloInput>(() => ({
    initialBalance: balance, profitTarget: evalTarget, maxDrawdown, ddType,
    lockFloorAtStart: ddType !== 'static' && lockFloorAtStart,
    lockOffset: ddType !== 'static' && lockFloorAtStart ? lockOffset : 0,
    consistency: evalConsistency / 100, dailyStop, dailyTarget,
    tradesPerDay: Math.ceil(tpd / Math.max(1, concurrent)),
    horizonTrades: maxTrades, runs, seed, source,
    winRate: winrate / 100, rewardRisk: rr, sizingMode, riskAmount: riskValue, riskPercent: riskValue,
    historicalPnls: source === 'empirical' && historyReady ? historicalPnls : [],
    bootstrapMode: useBlocks ? 'block' : 'iid',
    evalFee, activationFee: actFee, profitSplit: profitSplit / 100, payoutAmount: payoutSize,
  }), [balance, evalTarget, maxDrawdown, ddType, lockFloorAtStart, lockOffset, evalConsistency, dailyStop,
    dailyTarget, tpd, concurrent, maxTrades, runs, seed, source, winrate, rr, sizingMode, riskValue,
    historyReady, historicalPnls, useBlocks, evalFee, actFee, profitSplit, payoutSize]);

  useEffect(() => {
    const id = setTimeout(() => runMonteCarlo(mcInput), 300);
    return () => clearTimeout(id);
  }, [mcInput, runMonteCarlo]);

  // ── CSV Export ──
  const exportCSV = () => {
    if (!results.length) { alert(t('alerts.noResults')); return; }
    const pn = sweepVar === 'risk' ? 'Risk($)' : sweepVar === 'wr' ? 'Winrate(%)' : 'RR';
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const balFormatted = fmtMoney.money(balance, { decimals: 0, respectPrivacy: false });
    const evalFormatted = fmtMoney.money(evalTarget, { decimals: 0, respectPrivacy: false });
    let csv = `=== CONFIG ===\nTimestamp,${ts}\nBalance,"${balFormatted}"\nEval Target,"${evalFormatted}"\nWinrate,${winrate}%\nR:R,${rr}\n\n=== RESULTS ===\nParameter,Eval Pass%,Payout Pass%,Bust Rate%,Timeout%,Eval Avg,Eval Min,Payout Avg,Payout Min,EV\n`;
    results.forEach(r => {
      csv += `${r.val},${r.eval_rate.toFixed(1)},${r.payout_rate.toFixed(1)},${r.bust_rate.toFixed(1)},${r.timeout_rate.toFixed(1)},${r.eval_avg},${r.eval_min},${r.payout_avg},${r.payout_min},${r.ev.toFixed(2)}\n`;
    });
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `optimizer_${pn}_${ts}.csv`;
    document.body.appendChild(link); link.click(); document.body.removeChild(link);
  };

  // ── Sweep header label ──
  const sweepLabel = sweepVar === 'risk' ? t('sweep.labelRisk') : sweepVar === 'wr' ? t('sweep.labelWr') : t('sweep.labelRR');

  return (
    <>
      <GuideModal guideOpen={guideOpen} setGuideOpen={setGuideOpen} />

      <div className={styles['workspace']} data-testid="simulator-workspace">
        {/* Compact Embedded Workspace Header */}
        <div className={styles['workspace-header']}>
          <h3 style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>{t('title')}</h3>
          <button type="button" className={styles['btn-guide']} onClick={() => setGuideOpen(true)}>
            {t('btnGuide')}
          </button>
        </div>

        <div className={styles['layout']}>
          {/* ── Parameters Sidebar ── */}
          <div className={styles['sidebar']}>
            {/* Fund Rules */}
            <div className={styles['section-title']}>{t('sections.fundRules')}</div>

            <div className={styles['input-group']}>
              <label>{t('fund.preset')}</label>
              <select value={preset} onChange={e => { setPreset(e.target.value); loadPreset(e.target.value); }}>
                {SIMULATOR_PRESET_GROUPS.map((group) => (
                  <optgroup key={group.labelKey} label={t(group.labelKey)}>
                    {group.options.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
                <option value="custom">{t('fund.custom')}</option>
              </select>
            </div>

            <div className={styles['input-group']}>
              <label><span>{t('fund.balance')}</span><span>$</span></label>
              <input type="number" value={balance} onChange={e => setBalance(+e.target.value)} />
            </div>
            <div className={styles['input-group']}>
              <label><span>{t('fund.evalTarget')}</span><span>$</span></label>
              <input type="number" value={evalTarget} onChange={e => setEvalTarget(+e.target.value)} />
            </div>
            <div className={styles['input-group']}>
              <label><span>{t('fund.payoutTarget')}</span><span>$</span></label>
              <input type="number" value={payoutTarget} onChange={e => setPayoutTarget(+e.target.value)} />
            </div>
            <div className={styles['input-group']}>
              <label><span>{t('fund.evalConsistency')}</span><span>%</span></label>
              <input type="number" value={evalConsistency} onChange={e => setEvalConsistency(+e.target.value)} />
            </div>
            <div className={styles['input-group']}>
              <label><span>{t('fund.maxDrawdown')}</span><span>$</span></label>
              <input type="number" value={maxDrawdown} onChange={e => setMaxDrawdown(+e.target.value)} />
            </div>
            <div className={styles['input-group']}>
              <label>{t('fund.ddType')}</label>
              <select value={ddType} onChange={e => setDdType(e.target.value as SimDrawdownType)}>
                <option value="static">{t('fund.ddStatic')}</option>
                <option value="eod">{t('fund.ddEod')}</option>
                <option value="trailing">{t('fund.ddTrailing')}</option>
              </select>
            </div>
            {ddType !== 'static' && (
              <>
                <div className={styles['input-group']}>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={lockFloorAtStart}
                      onChange={e => setLockFloorAtStart(e.target.checked)}
                      style={{ width: 'auto' }}
                    />
                    <span>{t('fund.lockFloor')}</span>
                  </label>
                </div>
                {lockFloorAtStart && (
                  <div className={styles['input-group']}>
                    <label><span>{t('fund.lockOffset')}</span><span>$</span></label>
                    <input type="number" min={0} value={lockOffset} onChange={e => setLockOffset(Math.max(0, +e.target.value || 0))} />
                  </div>
                )}
              </>
            )}
            <div className={styles['input-group']}>
              <label>{t('fund.payoutRule')}</label>
              <select value={payoutRule} onChange={e => { setPayoutRule(e.target.value); updatePayoutRule(e.target.value); }}>
                <option value="standard">{t('fund.ruleStandard')}</option>
                <option value="consistency">{t('fund.ruleConsistency')}</option>
              </select>
            </div>

            {/* Strategy Engine */}
            <div className={styles['section-title']}>{t('sections.strategyEngine')}</div>

            {/* Quick Account Sync Card */}
            <div className="mb-3.5 p-3 rounded-lg bg-indigo-950/35 border border-indigo-500/20">
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                  {t('sync_card_title')}
                </span>
                <span className="text-xs text-gray-400 font-mono">
                  {activeAccount?.name || t('account_fallback')}
                </span>
              </div>
              <p className="text-xs text-gray-400 mb-2">
                {accountTrades.length > 0
                  ? t('sync_card_has_trades', { count: accountTrades.length })
                  : t('sync_card_no_trades')}
              </p>
              <button
                type="button"
                onClick={handleSyncFromAccount}
                disabled={!historyReady}
                className="w-full py-1.5 px-3 rounded-lg bg-indigo-600/80 hover:bg-indigo-600 text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-sm transition-all border border-indigo-400/30"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                {t('btn_sync')}
              </button>
            </div>

            <div className={styles['input-group']}>
              <label><span>{t('strategy.winrate')}</span><span>%</span></label>
              <input type="number" value={winrate} step={1} onChange={e => setWinrate(+e.target.value)} />
            </div>
            <div className={styles['input-group']}>
              <label><span>{t('strategy.rewardRisk')}</span><span>X</span></label>
              <input type="number" value={rr} step={0.1} onChange={e => setRr(+e.target.value)} />
            </div>
            <div className={styles['input-group']}>
              <label htmlFor="sim-risk"><span>{t('mc.riskPerTrade')}</span></label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input id="sim-risk" type="number" min={0} value={riskValue} onChange={e => setRiskValue(Math.max(0, +e.target.value || 0))} />
                <select
                  aria-label={t('mc.sizingMode')}
                  style={{ width: 72 }}
                  value={sizingMode}
                  onChange={e => {
                    const mode = e.target.value as MonteCarloSizingMode;
                    setSizingMode(mode);
                    setRiskValue(mode === 'percent' ? 1 : Math.round(maxDrawdown * 0.25));
                  }}
                >
                  <option value="fixed">$</option>
                  <option value="percent">%</option>
                </select>
              </div>
            </div>
            <div className={styles['input-group']}>
              <label><span>{t('strategy.maxTrades')}</span></label>
              <input type="number" value={maxTrades} onChange={e => setMaxTrades(+e.target.value)} />
            </div>
            <div className={styles['input-group']}>
              <label><span>{t('strategy.dailyStop')}</span><span>$</span></label>
              <input type="number" value={dailyStop} onChange={e => setDailyStop(+e.target.value)} />
            </div>
            <div className={styles['input-group']}>
              <label><span>{t('strategy.dailyTarget')}</span><span>$</span></label>
              <input type="number" value={dailyTarget} onChange={e => setDailyTarget(+e.target.value)} />
            </div>

            {/* Sweep Variable */}
            <div className={styles['section-title']}>{t('sections.sweepVariable')}</div>
            <div className={styles['input-group']}>
              <label>{t('sweep.variable')}</label>
              <select value={sweepVar} onChange={e => { setSweepVar(e.target.value); updateSweep(e.target.value); }}>
                <option value="risk">{t('sweep.labelRisk')}</option>
                <option value="wr">{t('sweep.labelWr')}</option>
                <option value="rr">{t('sweep.labelRR')}</option>
              </select>
            </div>
            <div className={styles['range-row']}>
              <div><label>{t('sweep.min')}</label><input type="number" value={sweepMin} onChange={e => setSweepMin(+e.target.value)} /></div>
              <div><label>{t('sweep.max')}</label><input type="number" value={sweepMax} onChange={e => setSweepMax(+e.target.value)} /></div>
              <div><label>{t('sweep.step')}</label><input type="number" value={sweepStep} onChange={e => setSweepStep(+e.target.value)} /></div>
            </div>

            {/* Business */}
            <div className={styles['section-title']}>{t('sections.business')}</div>
            <div className={styles['input-group']}>
              <label><span>{t('business.tradingVelocity')}</span><span>{t('units.tradesPerDay')}</span></label>
              <input type="number" value={tpd} onChange={e => setTpd(+e.target.value)} />
            </div>
            <div className={styles['input-group']}>
              <label><span>{t('business.targetFunded')}</span><span>{t('units.slots')}</span></label>
              <input type="number" value={concurrent} onChange={e => setConcurrent(+e.target.value)} />
            </div>
            <div className={styles['input-group']}>
              <label><span>{t('business.passPending')}</span></label>
              <input type="number" value={pending} onChange={e => setPending(+e.target.value)} />
            </div>
            <div className={styles['input-group']}>
              <label><span>{t('business.evalFee')}</span><span>$</span></label>
              <input type="number" value={evalFee} onChange={e => setEvalFee(+e.target.value)} />
            </div>
            <div className={styles['input-group']}>
              <label><span>{t('business.activationFee')}</span><span>$</span></label>
              <input type="number" min={0} value={actFee} onChange={e => setActFee(+e.target.value)} />
            </div>
            <div className={styles['input-group']}>
              <label><span>{t('mc.profitSplit')}</span><span>%</span></label>
              <input type="number" min={0} max={100} value={profitSplit} onChange={e => setProfitSplit(+e.target.value)} />
            </div>
            <div className={styles['input-group']}>
              <label><span>{t('business.payoutSize')}</span><span>$</span></label>
              <input type="number" value={payoutSize} onChange={e => setPayoutSize(+e.target.value)} />
            </div>
            <div className={styles['input-group']}>
              <label><span>{t('business.minTradingDays')}</span></label>
              <input type="number" value={minDays} onChange={e => setMinDays(+e.target.value)} />
            </div>

            <TradesLoadBanner compact />
            <button type="button" className={styles['btn-run']} data-testid="simulator-run" onClick={handleRun} disabled={isCalculating || !historyReady}>
              {isCalculating ? t('btnRunning', { p: progress }) : t('btnRun')}
            </button>
            {isCalculating && (
              <div style={{ textAlign: 'center', color: 'var(--accent-gold)', marginTop: 8, fontWeight: 'bold' }}>
                {t('btnRunning', { p: progress })}
              </div>
            )}
          </div>

          {/* ── Dashboard ── */}
          <div className={styles['dashboard']}>
            <MonteCarloPanel
              output={monteCarlo}
              isSimulating={isSimulating}
              runs={runs}
              onRunsChange={setRuns}
              source={source}
              onSourceChange={setSource}
              useBlocks={useBlocks}
              onUseBlocksChange={setUseBlocks}
              onRunAgain={() => setSeed(nextSeed)}
            />

            {/* KPI Grid */}
            <KPIGrid kpiResult={kpiResult} />

            {/* Chart */}
            <div className={styles['chart-container']}>
              <div className={styles['chart-header']}>
                <div>
                  <span className={styles['chart-title']}>{t('charts.optCurve')}</span>
                  <span className={styles['chart-subtitle']} style={{ marginLeft: 12 }}>{t('charts.optCurveSub')}</span>
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button
                    type="button"
                    onClick={() => {
                      setChartType(prev => (prev === 'area' ? 'bar' : 'area'));
                    }}
                    style={{ fontSize: 10, padding: '5px 10px', background: 'var(--bg-base)', color: 'var(--accent-gold)', border: '1px solid var(--accent-gold)', borderRadius: 4, cursor: 'pointer', whiteSpace: 'nowrap' }}
                  >
                    {t('charts.toggleChart')}
                  </button>
                  <button type="button" onClick={exportCSV} style={{ fontSize: 10, padding: '5px 10px', background: 'var(--bg-base)', color: 'var(--accent-gold)', border: '1px solid var(--accent-gold)', borderRadius: 4, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    {t('charts.exportCsv')}
                  </button>
                </div>
              </div>
              <div style={{ position: 'relative', height: '350px', width: '100%' }}>
                <canvas ref={chartRef} id="mcChart" />
              </div>
            </div>

            {/* Optimization Results Table */}
            <ResultsTable
              results={results}
              bestIndex={bestIndex}
              selectedRow={selectedRow}
              onRowClick={handleRowClick}
              sweepLabel={sweepLabel}
              formatSweep={formatSweep}
            />

            {/* Stratified Table */}
            <StratifiedTable
              stratVisible={stratVisible}
              isStratLoading={isStratLoading}
              stratRows={stratRows}
              kpiResult={kpiResult}
              onStratDblClick={handleStratDblClick}
            />

            {/* Business Calculator */}
            <div className={styles['biz-container']}>
              <div className={styles['chart-header']}>
                <span className={styles['chart-title']}>{t('biz.title')}</span>
                <span className={styles['chart-subtitle']}>{t('biz.subtitle')}</span>
              </div>
              <div className={styles['biz-funnel']}>
                <div className={styles['funnel-step']}><span className={styles['f-label']}>{t('biz.setupEvals')}</span><span className={styles['f-value']}>{bizResult?.setupEvals ?? '--'}</span></div>
                <div className={styles['funnel-arrow']}>→</div>
                <div className={styles['funnel-step']}><span className={styles['f-label']}>{t('biz.refillEvals')}</span><span className={styles['f-value']}>{bizResult?.en.toFixed(1) ?? '--'}</span></div>
                <div className={styles['funnel-arrow']}>→</div>
                <div className={styles['funnel-step']}><span className={styles['f-label']}>{t('biz.fundedSurvival')}</span><span className={`${styles['f-value']} ${styles['val-gold']}`}>{bizResult ? (bizResult.fs * 100).toFixed(1) + '%' : '--'}</span></div>
                <div className={styles['funnel-arrow']}>→</div>
                <div className={styles['funnel-step']}><span className={styles['f-label']}>{t('biz.payoutsMonth')}</span><span className={`${styles['f-value']} ${styles['val-good']}`}>{bizResult?.np?.toFixed(1) ?? '--'}</span></div>
              </div>
              <div className={styles['biz-grid']}>
                <div className={styles['biz-card']}><span className={styles['label']}>{t('biz.timePayout')}</span><span className={styles['value']}>{bizResult?.fd?.toFixed(1) ?? '--'}</span></div>
                <div className={styles['biz-card']}><span className={styles['label']}>{t('biz.timeRefill')}</span><span className={styles['value']}>{bizResult?.fd?.toFixed(1) ?? '--'}</span></div>
                <div className={styles['biz-card']}><span className={styles['label']}>{t('biz.expense')}</span><span className={`${styles['value']} ${styles['val-bad']}`}>{bizResult ? fmtMoney.money(-Math.abs(bizResult.ex), { decimals: 0, sign: 'always' }) : '--'}</span></div>
                <div className={styles['biz-card']}><span className={styles['label']}>{t('biz.revenue')}</span><span className={`${styles['value']} ${styles['val-good']}`}>{bizResult ? fmtMoney.money(Math.abs(bizResult.rv), { decimals: 0, sign: 'always' }) : '--'}</span></div>
                <div className={`${styles['biz-card']} ${styles['highlight']}`}>
                  <span className={styles['label']}>{t('biz.netProfit')}</span>
                  <span className={`${styles['value']} ${bizResult ? (bizResult.pr2 >= 0 ? styles['val-good'] : styles['val-bad']) : ''}`}>
                    {bizResult ? fmtMoney.money(bizResult.pr2, { decimals: 0, sign: 'always' }) : '--'}
                  </span>
                </div>
                <div className={styles['biz-card']}><span className={styles['label']}>{t('biz.roi')}</span><span className={styles['value']}>{bizResult ? bizResult.roi.toFixed(0) + '%' : '--%'}</span></div>
                <div className={styles['biz-card']}><span className={styles['label']}>{t('biz.breakeven')}</span><span className={styles['value']}>{bizResult ? bizResult.breakeven + ' ' + t('biz.breakEvenUnit') : '--'}</span></div>
                <div className={styles['biz-card']}><span className={styles['label']}>{t('biz.costFunded')}</span><span className={styles['value']}>{bizResult ? fmtMoney.money(bizResult.costFunded, { decimals: 0 }) : '--'}</span></div>
                <div className={styles['biz-card']}><span className={styles['label']}>{t('biz.revMult')}</span><span className={styles['value']}>{bizResult ? bizResult.multiplier.toFixed(2) + 'x' : '--x'}</span></div>
                <div className={styles['biz-card']}><span className={styles['label']}>{t('biz.annual')}</span><span className={`${styles['value']} ${styles['val-gold']}`}>{bizResult ? fmtMoney.money(bizResult.annual, { decimals: 0 }) : '--'}</span></div>
              </div>
            </div>

            {/* Analysis */}
            <AnalysisTable
              analysisRows={analysisRows}
              onWorkflowClick={handleWorkflow}
              riskOf={riskOf}
              formatSweep={formatSweep}
              maxDrawdown={maxDrawdown}
            />

            {/* Workflow */}
            <WorkflowViewer
              workflow={workflow}
              workflowRisk={workflowRisk}
              concurrent={concurrent}
              tpd={tpd}
              evalTarget={evalTarget}
              rr={rr}
              maxDrawdown={maxDrawdown}
              dailyTarget={dailyTarget}
              dailyStop={dailyStop}
              payoutSize={payoutSize}
            />
          </div>
        </div>
      </div>
    </>
  );
}
