/**
 * Mistakes the app can prove from the trade log itself. Pure: no React / store value imports
 * (later lanes import it outside the UI). Never written to the `mistake` column.
 */
import type { Account } from "@/store/useAccountStore";
import type { Trade } from "@/store/useTradeStore";
import { dailyLossLimit } from "@/lib/hardStop";
import { accountResetOverride } from "@/lib/propRisk";
import { isRatedForR, rMultiple } from "@/lib/risk";
import { tradingDayKey } from "@/lib/tradingDay";

/** A trade this soon after a losing one is a quick (revenge) re-entry. */
export const QUICK_REENTRY_MINUTES = 5;
/** A loss beyond this many R is oversized. */
export const OVERSIZED_LOSS_R = -1.2;
/** Risk above the previous (losing) trade's risk times this is "raised risk". */
export const RISK_UP_FACTOR = 1.2;

export const AUTO_MISTAKE_KINDS = ["afterLimit", "overMaxTrades", "quickReentry", "riskUp", "bigLoss"] as const;
export type AutoMistakeKind = (typeof AUTO_MISTAKE_KINDS)[number];

export type AutoMistakeMap = Map<string, AutoMistakeKind[]>;

export interface AutoMistakeKindSummary {
  kind: AutoMistakeKind;
  count: number;
  netPnl: number;
  /** Money lost, >= 0. bigLoss counts only the part beyond 1R. */
  cost: number;
}

export interface AutoMistakeSummary {
  /** Kinds with at least one trade, most expensive first. */
  kinds: AutoMistakeKindSummary[];
  /** Each flagged trade once, whatever its number of kinds. */
  total: { count: number; netPnl: number };
}

function cents(value: number): number {
  return Math.round(value * 100) / 100;
}

export function summarizeAutoMistakes(trades: readonly Trade[], byTrade: AutoMistakeMap): AutoMistakeSummary {
  const flagged = trades.filter((t) => byTrade.has(t.id));
  const kinds: AutoMistakeKindSummary[] = [];
  for (const kind of AUTO_MISTAKE_KINDS) {
    const own = flagged.filter((t) => byTrade.get(t.id)!.includes(kind));
    if (own.length === 0) continue;
    const netPnl = cents(own.reduce((sum, t) => sum + t.pnl, 0));
    const cost =
      kind === "bigLoss"
        ? cents(own.reduce((sum, t) => sum + Math.abs(t.pnl) - (t.riskAmount ?? 0), 0))
        : Math.max(0, -netPnl);
    kinds.push({ kind, count: own.length, netPnl, cost });
  }
  kinds.sort((a, b) => b.cost - a.cost || a.netPnl - b.netPnl);
  return {
    kinds,
    total: { count: flagged.length, netPnl: cents(flagged.reduce((sum, t) => sum + t.pnl, 0)) },
  };
}

/**
 * Pass ONE account's full history (filter by timeframe afterwards with `summarizeAutoMistakes`).
 * A trade has a single timestamp (CSV: usually the close), so `quickReentry` is an estimate.
 */
export function detectAutoMistakes(
  trades: readonly Trade[],
  account: Pick<Account, "initialBalance" | "rules">,
  tz: string,
): { byTrade: AutoMistakeMap; summary: AutoMistakeSummary } {
  const override = accountResetOverride(account as Account);
  // shortcut: rules are not versioned, today's limits are applied to old trades; version them if owners change limits often.
  const limit = dailyLossLimit(account.rules, account.initialBalance);
  const rawMax = Number(account.rules?.maxTradesPerDay);
  const maxTrades = Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : null;

  const sorted = trades
    .map((trade) => ({ trade, at: Date.parse(trade.date) }))
    .filter((x) => !Number.isNaN(x.at))
    .sort((a, b) => a.at - b.at || a.trade.id.localeCompare(b.trade.id));

  const days = new Map<string, typeof sorted>();
  for (const item of sorted) {
    const key = tradingDayKey(item.at, tz, override);
    const day = days.get(key);
    if (day) day.push(item);
    else days.set(key, [item]);
  }

  const byTrade: AutoMistakeMap = new Map();
  for (const day of days.values()) {
    let running = 0; // net PnL of strictly earlier timestamps
    let pending = 0; // net PnL of the current timestamp
    let breached = false;
    let lastLossAt: number | null = null; // latest losing trade at a strictly earlier timestamp
    let pendingLossAt: number | null = null;

    day.forEach(({ trade, at }, i) => {
      const prev = i > 0 ? day[i - 1] : null;
      if (prev && prev.at !== at) {
        running = cents(running + pending);
        pending = 0;
        lastLossAt = pendingLossAt;
        if (limit !== null && running <= -limit) breached = true;
      }

      const kinds: AutoMistakeKind[] = [];
      if (breached) kinds.push("afterLimit");
      if (maxTrades !== null && i >= maxTrades) kinds.push("overMaxTrades");
      if (lastLossAt !== null && at - lastLossAt <= QUICK_REENTRY_MINUTES * 60_000) kinds.push("quickReentry");
      if (
        prev && prev.at < at && prev.trade.pnl < 0 &&
        isRatedForR(prev.trade) && !prev.trade.riskIsEstimated &&
        isRatedForR(trade) && !trade.riskIsEstimated &&
        cents(trade.riskAmount!) > cents(prev.trade.riskAmount! * RISK_UP_FACTOR)
      ) {
        kinds.push("riskUp");
      }
      const r = isRatedForR(trade) ? rMultiple(trade.pnl, trade.riskAmount) : null;
      if (r !== null && r < OVERSIZED_LOSS_R) kinds.push("bigLoss");
      if (kinds.length > 0) byTrade.set(trade.id, kinds);

      pending += trade.pnl;
      if (trade.pnl < 0) pendingLossAt = at;
    });
  }

  return { byTrade, summary: summarizeAutoMistakes(trades, byTrade) };
}
