/** All-accounts risk rows. No formula of its own: hardStop (daily) + propRisk (drawdown). Pure. */
import type { Account } from "@/store/useAccountStore";
import { dailyLossLimit, dailyProfitTargetStatus, evaluateHardStop, netPnlOfTradingDay, type HardStopEvaluation } from "@/lib/hardStop";
import { bulenoxInactiveDays, computePayoutStatus } from "@/lib/payoutRules";
import { accountResetOverride, computePropRiskSnapshot, type PropRiskPayout, type PropRiskTrade } from "@/lib/propRisk";

export const DEFAULT_DRAWDOWN_ALERT_THRESHOLD = 80;

export type RiskState = "ok" | "warn" | "breach";

export interface RiskMetric {
  /** $ left before the limit; 0 once reached. */
  left: number;
  /** left / limit */
  ratio: number;
  state: RiskState;
}

export interface AccountRiskRow {
  id: string;
  name: string;
  daily: RiskMetric | null;
  drawdown: RiskMetric | null;
  todayPnl: number;
  /** Number of trades logged on the current trading day. */
  todayCount: number;
  /** Today's net PnL reached the configured daily profit target. */
  dailyTargetReached: boolean;
  /** Gross withdrawable payout amount when eligible and history is complete; else 0. */
  payoutAvailable: number;
  /** Trading days since last logged trade for Bulenox Master-tier accounts (>= 5), else null. */
  inactiveDays: number | null;
  /** smallest ratio of the configured limits; lower = more dangerous */
  danger: number;
}

/** The limit is sticky: once touched today, winning trades do not give room back. */
export function dailyLimitReached(e: Pick<HardStopEvaluation, "locked" | "state">): boolean {
  return e.locked || e.state === "breach";
}

/** $ left before today's loss limit; null without a limit. */
export function dailyLossLeft(e: Pick<HardStopEvaluation, "locked" | "state" | "limit" | "lossToday">): number | null {
  if (e.limit === null) return null;
  return dailyLimitReached(e) ? 0 : Math.max(0, e.limit - e.lossToday);
}

/** Non-archived accounts with a daily loss limit or a max drawdown configured. */
export function eligibleRiskAccounts(accounts: readonly Account[]): Account[] {
  return accounts.filter(
    (a) =>
      a.rules?.archived !== true &&
      (dailyLossLimit(a.rules, a.initialBalance) !== null || a.rules?.trailingMaxDrawdown > 0),
  );
}

export function buildAccountsRisk(input: {
  accounts: readonly Account[];
  trades: readonly PropRiskTrade[];
  payouts: readonly PropRiskPayout[];
  tz: string;
  now?: Date;
}): AccountRiskRow[] {
  const { trades, payouts, tz, now = new Date() } = input;

  const rows = eligibleRiskAccounts(input.accounts).map((account): AccountRiskRow => {
    const own = trades.filter((t) => t.accountId === account.id);
    const evaluation = evaluateHardStop({ trades: own, account, tz, prefsLoaded: true, now });

    let daily: RiskMetric | null = null;
    const left = dailyLossLeft(evaluation);
    if (evaluation.limit !== null && left !== null) {
      daily = { left, ratio: left / evaluation.limit, state: dailyLimitReached(evaluation) ? "breach" : evaluation.state };
    }

    let drawdown: RiskMetric | null = null;
    const max = account.rules.trailingMaxDrawdown;
    if (max > 0) {
      const snapshot = computePropRiskSnapshot(own, account, { tz, payouts, now });
      const left = snapshot.bufferRemaining;
      const threshold = account.rules.drawdownAlertThreshold || DEFAULT_DRAWDOWN_ALERT_THRESHOLD;
      const state = left <= 0 ? "breach" : snapshot.drawdownPercentage >= threshold ? "warn" : "ok";
      drawdown = { left, ratio: left / max, state };
    }

    const payoutStatus = computePayoutStatus(account, own, payouts, { tz, now });
    const payoutAvailable =
      payoutStatus && payoutStatus.eligible && !payoutStatus.historyIncomplete && payoutStatus.available > 0
        ? payoutStatus.available
        : 0;

    const todayPnl = netPnlOfTradingDay(own, evaluation.dayKey, tz, accountResetOverride(account));

    return {
      id: account.id,
      name: account.name,
      daily,
      drawdown,
      todayPnl,
      todayCount: evaluation.tradesTodayCount,
      dailyTargetReached: dailyProfitTargetStatus(todayPnl, account.rules, account.initialBalance)?.reached === true,
      payoutAvailable,
      inactiveDays: bulenoxInactiveDays(account, own, tz, now),
      danger: Math.min(daily?.ratio ?? Infinity, drawdown?.ratio ?? Infinity),
    };
  });

  return rows.sort((a, b) => a.danger - b.danger || a.name.localeCompare(b.name));
}
