import { UNRATED } from "@/lib/psychology";

const DEFAULT_SETUPS = ["Breakout", "Pullback", "Reversal", "Continuation", "Other"];

/** Defaults plus every setup already saved on a trade (and the form's current value), so none is lost. */
export function setupOptions(trades: { setup?: string }[], current?: string): string[] {
  const all = [...DEFAULT_SETUPS, ...trades.map((t) => t.setup), current];
  return Array.from(new Set(all.filter((s): s is string => !!s && s !== UNRATED)));
}
