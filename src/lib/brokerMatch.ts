import type { Account, BrokerMatch } from "@/store/useAccountStore";
import { resolveBrokerMatch } from "@/lib/propRisk";

export interface BrokerMatchInput {
  balance: { raw: string; touched: boolean };
  threshold: { raw: string; touched: boolean };
  /** What the app computes today (null = nothing to carry forward or compare with). */
  current: { currentBalance: number; breachLevel: number } | null;
  /** Balance to compare a lone threshold with when `current` is null. */
  fallbackBalance: number;
  now: Date;
}

/**
 * Turn the two "Match broker" fields into the value to store. Typing in either one moves `at`, so a
 * field left as prefilled would be stale: it takes today's computed number instead.
 */
export function buildBrokerMatch(input: BrokerMatchInput): { match?: BrokerMatch; error?: "positive" | "below" } {
  const read = (field: BrokerMatchInput["balance"], computed: number | undefined) =>
    field.raw.trim() === "" ? undefined : !field.touched && computed !== undefined ? computed : Number(field.raw);
  const balance = read(input.balance, input.current?.currentBalance);
  const threshold = read(input.threshold, input.current?.breachLevel);
  if ([balance, threshold].some((n) => n !== undefined && !(Number.isFinite(n) && n > 0))) return { error: "positive" };
  if (threshold !== undefined && threshold >= (balance ?? input.current?.currentBalance ?? input.fallbackBalance)) {
    return { error: "below" };
  }
  if (balance === undefined && threshold === undefined) return {};
  return { match: { at: input.now.toISOString(), balance, threshold } };
}

const RECENT_MATCH_MS = 6 * 60 * 60 * 1000;

/**
 * Non-null = a balance was matched recently, so a trade logged now may already be inside it. The value
 * is the date to store for such a trade: just before the match, where `propRisk` does not add it again
 * (it counts everything up to and including `at` as part of the matched balance).
 */
export function preMatchDate(account: Account | null | undefined, now: Date = new Date()): Date | null {
  const match = resolveBrokerMatch(account);
  // A threshold alone replaces no balance, so there is nothing to count twice.
  if (match?.balance === undefined) return null;
  const at = new Date(match.at).getTime();
  const age = now.getTime() - at;
  // 1 s, not more: a longer step could cross the trading-day reset.
  return age >= 0 && age <= RECENT_MATCH_MS ? new Date(at - 1000) : null;
}
