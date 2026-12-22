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

// Recorded amounts are gross; money received is the trader's share (unknown split: as recorded).
function netAmount(p: AccountPayout, splits: ReadonlyMap<string, number | null>): number {
  return (safeNonNegative(p.amount) * (splits.get(p.accountId) ?? 100)) / 100;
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
  const splits = new Map(accounts.map((a) => [a.id, payoutSplit(a)]));
  for (const p of payouts) {
    payoutsSum += netAmount(p, splits);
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
 * Sums what the trader received (same split rule as the portfolio total), grouped by `accountId`.
 */
export function sumPayoutsByAccount(
  accounts: readonly Account[],
  payouts: readonly AccountPayout[],
): Record<string, number> {
  const splits = new Map(accounts.map((a) => [a.id, payoutSplit(a)]));
  const map: Record<string, number> = {};
  for (const p of payouts) {
    const amt = netAmount(p, splits);
    if (amt <= 0) continue;
    map[p.accountId] = (map[p.accountId] ?? 0) + amt;
  }
  for (const id in map) map[id] = Number(map[id].toFixed(2));
  return map;
}
