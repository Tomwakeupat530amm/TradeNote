import { accountResetOverride } from "@/lib/propRisk";
import type { Account } from "@/store/useAccountStore";
import { fnv1aHex, type ImportedTrade } from "./adapters";
import { findLikelyManualDuplicates, type ExistingTrade } from "./duplicates";

/** Target value for "do not import this source account"; "" = not chosen yet. */
export const SKIP_TARGET = "skip";
const STORAGE_KEY = "tradenote.csvAccountMap";

export interface SourceAccount {
  name: string;
  count: number;
  netPnl: number;
}

export function summarizeSourceAccounts(trades: readonly ImportedTrade[]): SourceAccount[] {
  const map = new Map<string, SourceAccount>();
  for (const t of trades) {
    const name = t.sourceAccount ?? "";
    const entry = map.get(name) ?? { name, count: 0, netPnl: 0 };
    entry.count += 1;
    entry.netPnl = Math.round((entry.netPnl + t.pnl) * 1e6) / 1e6;
    map.set(name, entry);
  }
  return [...map.values()];
}

/** 2+ named source accounts = the user maps each one. */
export function isMultiAccount(sources: readonly SourceAccount[]): boolean {
  return sources.filter((s) => s.name !== "").length >= 2;
}

function readChoices(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

export function rememberTarget(sourceName: string, target: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readChoices(), [fnv1aHex(sourceName)]: target }));
  } catch {
    // Storage blocked or full: the choice is just not remembered.
  }
}

const nameKey = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Earlier choice, then a single account with the same name, else "" (not chosen). */
export function defaultTarget(sourceName: string, accounts: readonly Account[]): string {
  const saved = readChoices()[fnv1aHex(sourceName)];
  if (saved === SKIP_TARGET || accounts.some((a) => a.id === saved)) return saved;
  const key = nameKey(sourceName);
  const matches = key ? accounts.filter((a) => nameKey(a.name) === key) : [];
  return matches.length === 1 ? matches[0].id : "";
}

export type PreviewStatus = "new" | "duplicate" | "manual" | "excluded";

export interface PreviewRow {
  trade: ImportedTrade;
  /** null = this row's source account is not imported */
  accountId: string | null;
  status: PreviewStatus;
  /** "manual" rows: the hand log is one trading day after the row */
  late?: boolean;
  /** key for bringing a "manual" row back */
  key: string;
}

export function buildPreviewRows(input: {
  trades: readonly ImportedTrade[];
  targetOf: (trade: ImportedTrade) => string | null;
  existing: readonly ExistingTrade[];
  accounts: readonly Account[];
  tz: string;
}): PreviewRow[] {
  const known = new Set(
    input.existing.filter((t) => t.externalId?.trim()).map((t) => `${t.accountId}|${t.externalId!.trim()}`),
  );
  const rows: PreviewRow[] = input.trades.map((trade, i) => {
    const accountId = input.targetOf(trade);
    const ext = trade.externalId?.trim();
    const key = `${accountId}|${ext || i}`;
    if (!accountId) return { trade, accountId, key, status: "excluded" };
    if (ext && known.has(`${accountId}|${ext}`)) return { trade, accountId, key, status: "duplicate" };
    if (ext) known.add(`${accountId}|${ext}`);
    return { trade, accountId, key, status: "new" };
  });

  for (const account of input.accounts) {
    const candidates = rows.filter((r) => r.accountId === account.id && r.status === "new");
    if (candidates.length === 0) continue;
    const hidden = findLikelyManualDuplicates(candidates.map((r) => r.trade), input.existing, {
      accountId: account.id,
      tz: input.tz,
      resetOverride: accountResetOverride(account),
    });
    hidden.forEach((late, i) => Object.assign(candidates[i], { status: "manual", late }));
  }
  return rows;
}
