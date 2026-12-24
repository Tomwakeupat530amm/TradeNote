'use client';

import { useTranslations } from 'next-intl';
import { useFormat } from '@/lib/useFormat';
import type { MonteCarloOutput, MonteCarloSource } from '../monteCarloEngine';
import { SMALL_SAMPLE_THRESHOLD } from '../monteCarloEngine';
import { FanChart, Histogram, PercentileBars } from './MonteCarloCharts';

export const RUN_COUNTS = [500, 1000, 2000, 5000];

interface MonteCarloPanelProps {
  output: MonteCarloOutput | null;
  isSimulating: boolean;
  runs: number;
  onRunsChange: (runs: number) => void;
  source: MonteCarloSource;
  onSourceChange: (source: MonteCarloSource) => void;
  useBlocks: boolean;
  onUseBlocksChange: (value: boolean) => void;
  onRunAgain: () => void;
}

const CARD = 'rounded-card border border-line bg-surface-1/80 p-4';
const CONTROL = 'rounded-control border border-line bg-surface-0 px-2.5 py-1.5 text-label text-ink';

function Kpi({ label, value, sub, tone = 'text-ink' }: { label: string; value: string; sub: string; tone?: string }) {
  return (
    <div className={`${CARD} min-w-0`}>
      <div className="text-label text-ink-muted">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular-nums ${tone}`}>{value}</div>
      <div className="mt-1 text-label text-ink-faint tabular-nums">{sub}</div>
    </div>
  );
}

export function MonteCarloPanel({
  output, isSimulating, runs, onRunsChange, source, onSourceChange, useBlocks, onUseBlocksChange, onRunAgain,
}: MonteCarloPanelProps) {
  const t = useTranslations('Simulator.mc');
  const fmt = useFormat();
  const money = (v: number) => fmt.money(v, { decimals: 0 });

  const ruin = output?.ruinRate.percent ?? 0;
  const ruinTone = ruin < 5 ? 'text-profit' : ruin < 20 ? 'text-warn' : 'text-loss';
  const ci = (p: MonteCarloOutput['passRate']) =>
    t('ci', { mcse: p.mcsePercent.toFixed(1), low: p.ci95LowPercent.toFixed(1), high: p.ci95HighPercent.toFixed(1) });
  const hasData = output !== null && !output.isEmptySample;

  return (
    <section className="flex min-w-0 flex-col gap-4" data-testid="mc-panel" aria-busy={isSimulating}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="mr-auto text-sm font-semibold text-ink">{t('title')}</h4>
        <select aria-label={t('source')} className={CONTROL} value={source} onChange={e => onSourceChange(e.target.value as MonteCarloSource)}>
          <option value="parametric">{t('parametric')}</option>
          <option value="empirical">{t('empirical')}</option>
        </select>
        {source === 'empirical' && (
          <label className="flex items-center gap-1.5 text-label text-ink-muted">
            <input type="checkbox" checked={useBlocks} onChange={e => onUseBlocksChange(e.target.checked)} />
            {t('blocks')}
          </label>
        )}
        <select aria-label={t('runs')} className={CONTROL} value={runs} onChange={e => onRunsChange(Number(e.target.value))}>
          {RUN_COUNTS.map(n => <option key={n} value={n}>{t('runsOption', { n })}</option>)}
        </select>
        <button type="button" className={`${CONTROL} cursor-pointer font-semibold hover:border-accent`} onClick={onRunAgain}>
          {t('runAgain')}
        </button>
        {output && (
          <span className="rounded-full border border-line px-2 py-0.5 text-label tabular-nums text-ink-faint">
            {t('seed', { seed: String(output.seed) })}
          </span>
        )}
      </div>

      {output?.isSmallSample && (
        <p role="status" className="rounded-control border border-warn/40 bg-warn/10 px-3 py-2 text-label text-warn">
          {t('smallSample', { count: output.sampleSize, min: SMALL_SAMPLE_THRESHOLD })}
        </p>
      )}
      {output?.isEmptySample && (
        <p role="status" className="rounded-control border border-warn/40 bg-warn/10 px-3 py-2 text-label text-warn">
          {t('emptySample')}
        </p>
      )}
      {!output && <p className="text-label text-ink-muted">{t('computing')}</p>}

      {hasData && (
        <div className={`flex min-w-0 flex-col gap-4 ${isSimulating ? 'opacity-60' : ''}`}>
          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-4">
            <Kpi
              label={output.mode === 'target' ? t('passProb') : t('survivalProb')}
              value={`${output.passRate.percent.toFixed(1)}%`}
              sub={ci(output.passRate)}
              tone="text-accent"
            />
            <Kpi label={t('ruin')} value={`${ruin.toFixed(1)}%`} sub={ci(output.ruinRate)} tone={ruinTone} />
            <Kpi
              label={t('medianEquity')}
              value={money(output.finalEquity.p50)}
              sub={t('iqr', { low: money(output.finalEquity.p25), high: money(output.finalEquity.p75) })}
            />
            <Kpi
              label={t('p95Drawdown')}
              value={money(output.maxDrawdownDollar.p95)}
              sub={t('p95Detail', {
                pct: output.maxDrawdownPercent.p95.toFixed(1),
                streak: Math.round(output.longestLosingStreak.p95),
              })}
            />
          </div>
          <p className="text-label text-ink-faint tabular-nums">
            {t('footnote', { timeout: output.timeoutRate.percent.toFixed(1), ev: money(output.propNetEv.mean) })}
          </p>

          <div className={CARD}>
            <h5 className="mb-2 text-label font-semibold text-ink">{t('fanTitle')}</h5>
            <FanChart output={output} />
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-3 xl:grid-cols-2">
            <div className={`${CARD} min-w-0`}>
              <h5 className="mb-2 text-label font-semibold text-ink">{t('equityDist')}</h5>
              <Histogram bins={output.equityHistogram} />
            </div>
            <div className={`${CARD} min-w-0`}>
              <h5 className="mb-2 text-label font-semibold text-ink">{t('ddDist')}</h5>
              <Histogram bins={output.drawdownHistogram} />
            </div>
            <div className={CARD}>
              <h5 className="mb-2 text-label font-semibold text-ink">{t('streakTitle')}</h5>
              <PercentileBars summary={output.longestLosingStreak} format={v => v.toFixed(0)} />
            </div>
            <div className={CARD}>
              <h5 className="mb-2 text-label font-semibold text-ink">{t('ddTitle')}</h5>
              <PercentileBars summary={output.maxDrawdownDollar} format={money} />
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
