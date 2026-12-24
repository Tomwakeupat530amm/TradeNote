'use client';

import { useTranslations } from 'next-intl';
import {
  Area, Bar, BarChart, CartesianGrid, Cell, ComposedChart, Line, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { useFormat } from '@/lib/useFormat';
import type { FanChartPoint, MonteCarloOutput } from '../monteCarloEngine';
import type { DistributionSummary, HistogramBin, HistogramZone } from '../monteCarloStats';

const INK_FAINT = 'var(--color-ink-faint)';
const LINE = 'var(--color-line)';
const ZONE_FILL: Record<HistogramZone, string> = {
  loss: 'var(--color-loss)',
  profit: 'var(--color-accent)',
  target: 'var(--color-profit)',
};
const TICK = { fill: INK_FAINT, fontSize: 11 };
const TOOLTIP = 'rounded-control border border-line-strong bg-surface-2 px-3 py-2 text-label text-ink tabular-nums shadow-overlay';
const PERCENTILES = ['p95', 'p75', 'p50', 'p25', 'p5'] as const;
const SAMPLES = ['s0', 's1', 's2', 's3', 's4'] as const;

export function FanChart({ output }: { output: MonteCarloOutput }) {
  const t = useTranslations('Simulator.mc');
  const fmt = useFormat();
  const refs = [
    { key: 'initial', value: output.initialBalance, color: INK_FAINT, label: t('initialLine') },
    { key: 'target', value: output.targetEquity, color: 'var(--color-profit)', label: t('targetLine') },
    { key: 'floor', value: output.breachFloorInitial, color: 'var(--color-loss)', label: t('floorLine') },
  ].filter((r): r is typeof r & { value: number } => r.value !== null);
  const values = [...output.fanSeries.flatMap(p => [p.p5, p.p95]), ...refs.map(r => r.value)];

  return (
    <>
      <div className="h-72 w-full min-w-0">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={output.fanSeries} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={LINE} vertical={false} />
            <XAxis dataKey="trade" tick={TICK} stroke={LINE} />
            <YAxis
              tick={TICK}
              stroke={LINE}
              width={64}
              domain={[Math.min(...values), Math.max(...values)]}
              allowDataOverflow
              tickFormatter={(v: number) => fmt.compactMoney(v)}
            />
            <Tooltip
              content={({ active, payload }) => {
                const point = payload?.[0]?.payload as FanChartPoint | undefined;
                if (!active || !point) return null;
                return (
                  <div className={TOOLTIP}>
                    <div className="mb-1 text-ink-muted">{t('tradeN', { n: point.trade })}</div>
                    {PERCENTILES.map(k => (
                      <div key={k} className="flex justify-between gap-4">
                        <span className="text-ink-muted">{k.toUpperCase()}</span>
                        <span>{fmt.money(point[k], { decimals: 0 })}</span>
                      </div>
                    ))}
                  </div>
                );
              }}
            />
            <Area dataKey={(p: FanChartPoint) => [p.p5, p.p95]} stroke="none" fill="var(--color-accent)" fillOpacity={0.12} isAnimationActive={false} />
            <Area dataKey={(p: FanChartPoint) => [p.p25, p.p75]} stroke="none" fill="var(--color-accent)" fillOpacity={0.24} isAnimationActive={false} />
            {SAMPLES.map(k => (
              <Line key={k} dataKey={k} stroke={INK_FAINT} strokeWidth={1} strokeOpacity={0.35} dot={false} activeDot={false} isAnimationActive={false} />
            ))}
            <Line dataKey="p50" stroke="var(--color-accent)" strokeWidth={2.5} dot={false} isAnimationActive={false} />
            {refs.map(r => <ReferenceLine key={r.key} y={r.value} stroke={r.color} strokeDasharray="5 4" />)}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-label text-ink-muted">
        <span>{t('bandLegend')}</span>
        {refs.map(r => (
          <span key={r.key} className="flex items-center gap-1.5">
            <span className="inline-block w-4 border-t border-dashed" style={{ borderColor: r.color }} />
            {r.label}
          </span>
        ))}
      </div>
    </>
  );
}

export function Histogram({ bins }: { bins: HistogramBin[] }) {
  const t = useTranslations('Simulator.mc');
  const fmt = useFormat();
  return (
    <div className="h-48 w-full min-w-0">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={bins} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
          <XAxis dataKey="midpoint" tick={TICK} stroke={LINE} tickFormatter={(v: number) => fmt.compactMoney(v)} />
          <YAxis hide />
          <Tooltip
            cursor={{ fill: LINE, fillOpacity: 0.4 }}
            content={({ active, payload }) => {
              const bin = payload?.[0]?.payload as HistogramBin | undefined;
              if (!active || !bin) return null;
              return (
                <div className={TOOLTIP}>
                  <div>{fmt.money(bin.x0, { decimals: 0 })} – {fmt.money(bin.x1, { decimals: 0 })}</div>
                  <div className="text-ink-muted">{t('binShare', { percent: bin.percent.toFixed(1), count: bin.count })}</div>
                </div>
              );
            }}
          />
          <Bar dataKey="count" radius={[3, 3, 0, 0]} isAnimationActive={false}>
            {bins.map(b => <Cell key={b.x0} fill={ZONE_FILL[b.zone]} />)}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function PercentileBars({ summary, format }: { summary: DistributionSummary; format: (v: number) => string }) {
  const scale = summary.p95 > 0 ? summary.p95 : 1;
  return (
    <dl className="flex flex-col gap-2">
      {(['p50', 'p75', 'p95'] as const).map(k => (
        <div key={k} className="flex items-center gap-2 text-label">
          <dt className="w-8 text-ink-muted">{k.toUpperCase()}</dt>
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-surface-0">
            <div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, (summary[k] / scale) * 100)}%` }} />
          </div>
          <dd className="min-w-16 text-right tabular-nums text-ink">{format(summary[k])}</dd>
        </div>
      ))}
    </dl>
  );
}
