import type { AccountRules } from "@/store/useAccountStore";

export const DEFAULT_QUICK_ASSETS: readonly string[] = [
  "MNQ",
  "NQ",
  "MES",
  "ES",
  "XAUUSD",
  "EURUSD",
];

export const DEFAULT_MAX_QUICK_CHIPS = 8;

function normalizeAsset(raw: string): string {
  return raw.trim().toUpperCase();
}

export function normalizeQuickAssets(list?: readonly string[] | null): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const norm = normalizeAsset(item);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

export function parseQuickAssetsInput(raw: string): string[] {
  if (!raw) return [];
  return normalizeQuickAssets(raw.split(/[,;\n]+/));
}

export function formatQuickAssetsInput(assets?: readonly string[] | null): string {
  return normalizeQuickAssets(assets).join(", ");
}

/**
 * Resolve quick-pick asset chips for an account:
 * - If account.rules.quickAssets is configured, keep its order first (so quickAssets[0] is the default asset),
 *   then append recently traded symbols of this account up to `maxChips`.
 * - If account.rules.quickAssets is empty/unset, surface recently traded symbols of this account first,
 *   followed by DEFAULT_QUICK_ASSETS, capped at `maxChips`.
 */
export function resolveQuickAssets(
  account?: { rules?: Partial<AccountRules> | null } | null,
  accountTrades?: readonly { asset: string; date?: string }[],
  maxChips: number = DEFAULT_MAX_QUICK_CHIPS,
): string[] {
  const cap = Math.max(1, Math.floor(maxChips));
  const configured = normalizeQuickAssets(account?.rules?.quickAssets);

  const recentAssets: string[] = [];
  if (Array.isArray(accountTrades) && accountTrades.length > 0) {
    const sorted = [...accountTrades].sort((a, b) => {
      const ta = a.date ? Date.parse(a.date) : 0;
      const tb = b.date ? Date.parse(b.date) : 0;
      return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
    });
    const seenRecent = new Set<string>();
    for (const tr of sorted) {
      const norm = normalizeAsset(tr.asset || "");
      if (!norm || seenRecent.has(norm)) continue;
      seenRecent.add(norm);
      recentAssets.push(norm);
    }
  }

  const merged =
    configured.length > 0
      ? [...configured, ...recentAssets]
      : [...recentAssets, ...DEFAULT_QUICK_ASSETS];

  return normalizeQuickAssets(merged).slice(0, cap);
}
