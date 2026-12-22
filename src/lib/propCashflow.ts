import { payoutSplit } from "@/lib/payoutRules";
import type { Account } from "@/store/useAccountStore";
import type { AccountPayout } from "@/store/usePayoutStore";

export interface PortfolioCashflowSummary {
  totalSpent: number;
  totalPayouts: number;
  netCashflow: number;
  roiPercent: number | null;
  accountsWithCostCount: number;
}

function safeNonNegative(value: unknown): number {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n;
}

/**
 * Computes portfolio-wide real prop-firm cashflow across ALL accounts
 * (including breached/failed/inactive evals) and ALL recorded payouts.
 */
export function computePortfolioCashflow(
  accounts: readonly Account[],
  payouts: readonly AccountPayout[],
): PortfolioCashflowSummary {
  let spentSum = 0;
  let accountsWithCostCount = 0;

  for (const acc of accounts) {
    const cost = safeNonNegative(acc.purchaseCost);
    if (cost > 0) {
      spentSum += cost;
      accountsWithCostCount += 1;
    }
  }

  let payoutsSum = 0;
  // Recorded amounts are gross; money received is the trader's share (unknown split: as recorded).
  const splits = new Map(accounts.map((a) => [a.id, payoutSplit(a)]));
  for (const p of payouts) {
    payoutsSum += (safeNonNegative(p.amount) * (splits.get(p.accountId) ?? 100)) / 100;
  }

  const totalSpent = Number(spentSum.toFixed(2));
  const totalPayouts = Number(payoutsSum.toFixed(2));
  const netCashflow = Number((totalPayouts - totalSpent).toFixed(2));
  const roiPercent = totalSpent > 0 ? ((totalPayouts - totalSpent) / totalSpent) * 100 : null;

  return {
    totalSpent,
    totalPayouts,
    netCashflow,
    roiPercent,
    accountsWithCostCount,
  };
}

/**
 * Sums positive payout amounts grouped by `accountId`.
 */
export function sumPayoutsByAccount(payouts: readonly AccountPayout[]): Record<string, number> {
  const map: Record<string, number> = {};
  for (const p of payouts) {
    const amt = safeNonNegative(p.amount);
    if (amt <= 0) continue;
    map[p.accountId] = Number(((map[p.accountId] ?? 0) + amt).toFixed(2));
  }
  return map;
}
