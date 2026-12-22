import type { BrokerMatch } from "@/store/useAccountStore";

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
