/** One rule for this week: the costliest automatic mistake of the 4 weeks before it. Pure. */
import type { Account } from "@/store/useAccountStore";
import type { Trade } from "@/store/useTradeStore";
import { isTradingDayInTimeframe } from "@/lib/analyticsMath";
import { AUTO_MISTAKE_KINDS, summarizeAutoMistakes, type AutoMistakeKind, type AutoMistakeMap } from "@/lib/autoMistakes";
import { accountResetOverride } from "@/lib/propRisk";
import { tradingDayKey } from "@/lib/tradingDay";

const WINDOW_DAYS = 28;
const MIN_TRADES = 2;

export interface WeeklyRule {
  kind: AutoMistakeKind;
  /** Money lost to this mistake in the window, > 0. */
  cost: number;
  /** This week's trades with this mistake. */
  violations: number;
}

/** First trading-day key of the window: 28 days before this week's Monday. */
function windowStartKey(todayKey: string): string {
  const day = new Date(`${todayKey}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7) - WINDOW_DAYS);
  return day.toISOString().slice(0, 10);
}

/** `byTrade` = `detectAutoMistakes` over the account's FULL history. */
export function pickWeeklyRule(
  trades: readonly Trade[],
  byTrade: AutoMistakeMap,
  account: Account,
  tz: string,
  now: Date = new Date(),
): WeeklyRule | null {
  const override = accountResetOverride(account);
  const todayKey = tradingDayKey(now, tz, override);
  const from = windowStartKey(todayKey);
  const before: Trade[] = [];
  const thisWeek: Trade[] = [];
  for (const trade of trades) {
    if (!byTrade.has(trade.id)) continue;
    const key = tradingDayKey(trade.date, tz, override);
    if (isTradingDayInTimeframe(key, todayKey, "week")) thisWeek.push(trade);
    else if (key >= from) before.push(trade);
  }

  const { kinds } = summarizeAutoMistakes(before, byTrade);
  let worst: { kind: AutoMistakeKind; cost: number } | null = null;
  // Own loop: ties follow AUTO_MISTAKE_KINDS, not the summary's netPnl tie-break.
  for (const kind of AUTO_MISTAKE_KINDS) {
    const own = kinds.find((k) => k.kind === kind);
    if (own && own.count >= MIN_TRADES && own.cost > (worst?.cost ?? 0)) worst = { kind, cost: own.cost };
  }
  if (!worst) return null;
  const { kind } = worst;
  return { ...worst, violations: thisWeek.filter((t) => byTrade.get(t.id)!.includes(kind)).length };
}
