import { accountResetOverride } from "@/lib/propRisk";
import type { Account } from "@/store/useAccountStore";
import type { NewTradeInput } from "@/store/useTradeStore";
import { findLikelyManualDuplicates, type ExistingTrade } from "./duplicates";

export type PreviewStatus = "new" | "duplicate" | "manual";

export interface PreviewRow {
  trade: NewTradeInput;
  accountId: string;
  status: PreviewStatus;
  /** key for bringing a "manual" row back */
  key: string;
}

export function buildPreviewRows(input: {
  trades: readonly NewTradeInput[];
  accountId: string;
  existing: readonly ExistingTrade[];
  accounts: readonly Account[];
  tz: string;
}): PreviewRow[] {
  const known = new Set(
    input.existing.filter((t) => t.externalId?.trim()).map((t) => `${t.accountId}|${t.externalId!.trim()}`),
  );
  const rows: PreviewRow[] = input.trades.map((trade, i) => {
    const { accountId } = input;
    const ext = trade.externalId?.trim();
    const key = `${accountId}|${ext || i}`;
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
    hidden.forEach((i) => (candidates[i].status = "manual"));
  }
  return rows;
}
