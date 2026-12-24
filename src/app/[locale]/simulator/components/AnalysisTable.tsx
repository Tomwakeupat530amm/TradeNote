'use client';

import { useTranslations } from 'next-intl';
import styles from '../simulator.module.css';
import { useFormat } from '@/lib/useFormat';
import { type AnalysisRow } from '../useOptimizer';

/** Bands by risk as a share of max drawdown, so $200 is not "safe" on a $300 account. */
export function riskBand(risk: number, maxDrawdown: number) {
  const ratio = maxDrawdown > 0 ? risk / maxDrawdown : Infinity;
  if (ratio <= 0.1) return 'typeSafe';
  if (ratio <= 0.15) return 'typeBalance';
  if (ratio <= 0.25) return 'typeRisky';
  if (ratio <= 0.3) return 'typeHighRisk';
  return 'typeViolent';
}

interface AnalysisTableProps {
  analysisRows: AnalysisRow[];
  onWorkflowClick: (value: number) => void;
  riskOf: (value: number) => number;
  maxDrawdown: number;
  formatSweep: (value: number) => string;
}

export function AnalysisTable({ analysisRows, onWorkflowClick, riskOf, maxDrawdown, formatSweep }: AnalysisTableProps) {
  const t = useTranslations('Simulator');
  const fmt = useFormat();

  return (
    <div className={styles['biz-container']}>
      <div className={styles['chart-header']}>
        <span className={styles['chart-title']}>{t('analysis.title')}</span>
        <span className={styles['chart-subtitle']}>{t('analysis.subtitle')}</span>
      </div>
      <div className={styles['table-scroll']} style={{ maxHeight: 280 }}>
        <table id="optAnalysisTable">
          <thead>
            <tr><th>{t('analysis.colRisk')}</th><th>{t('analysis.colType')}</th><th>{t('analysis.colSetupEvals')}</th><th>{t('analysis.colSetupCost')}</th><th>{t('analysis.colFundSurv')}</th><th>{t('analysis.colProfit')}</th><th>{t('analysis.colAnnual')}</th><th>{t('analysis.colSelect')}</th></tr>
          </thead>
          <tbody>
            {analysisRows.map((row, idx) => {
              const r = row.r, er = r.eval_rate / 100;
              const fs = er > 0 ? Math.min(1, (r.payout_rate / 100) / er) * 100 : 0;
              const best = idx === 0;
              return (
                <tr
                  key={idx}
                  className={best ? styles['best-row'] : ''}
                  style={{ cursor: 'pointer' }}
                  onClick={() => onWorkflowClick(r.val)}
                >
                  <td><b>{formatSweep(r.val)}</b></td>
                  <td style={{ fontSize: 11 }}>{t(`analysis.${riskBand(riskOf(r.val), maxDrawdown)}`)}</td>
                  <td>{row.setupEvals || '--'}</td>
                  <td>{fmt.money(row.setupCost, { decimals: 0 })}</td>
                  <td style={{ color: fs > 70 ? 'var(--success)' : fs > 50 ? 'var(--accent-gold)' : 'var(--danger)' }}>{fs.toFixed(1)}%</td>
                  <td style={{ color: 'var(--success)', fontWeight: 'bold' }}>{fmt.money(row.pr2, { decimals: 0 })}</td>
                  <td>{fmt.money(row.annual, { decimals: 0 })}</td>
                  <td style={{ color: 'var(--accent-gold)', fontSize: 11 }}>{best ? t('analysis.best') : t('analysis.pick')}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
