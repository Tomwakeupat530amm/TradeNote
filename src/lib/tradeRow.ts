/** Pure NewTradeInput -> `trades` insert row. Shared by the store (browser) and the Telegram bot (server). */
import { rMultiple } from "@/lib/risk";
import type { NewTradeInput } from "@/store/useTradeStore";

/** Stored R-multiple, rounded to 2 decimals like legacy rows; null when unrated. */
export function storedRMultiple(pnl: number, risk: number | null): number | null {
  const r = rMultiple(pnl, risk);
  return r === null ? null : Number(r.toFixed(2));
}

export function toTradeInsertRow(trade: NewTradeInput, userId: string, screenshotPath: string | null): Record<string, unknown> {
  const row: Record<string, unknown> = {
    user_id: userId,
    account_id: trade.accountId,
    asset: trade.asset,
    lot_size: trade.lotSize,
    pnl: trade.pnl,
    result: trade.result,
    setup: trade.setup,
    confluences: trade.confluences,
    emotion: trade.emotion,
    mistake: trade.mistake,
    notes: trade.notes,
    screenshot_path: screenshotPath,
  };

  // P3: explicit nulls (never undefined / never a 500 fallback); new rows are never "estimated".
  const riskAmount = trade.riskAmount != null && trade.riskAmount > 0 ? trade.riskAmount : null;
  row.risk_amount = riskAmount;
  row.r_multiple = storedRMultiple(trade.pnl, riskAmount);
  row.risk_is_estimated = false;
  if (trade.session !== undefined) row.session = trade.session;
  if (trade.checklistResults !== undefined) row.checklist_results = trade.checklistResults;
  if (trade.date) row.date = trade.date;
  // Patch 111 optional columns: only send when non-default so pre-111 DBs work on first try for normal logs.
  if (trade.side === "Long" || trade.side === "Short") row.side = trade.side;
  if (trade.grossPnl != null) row.gross_pnl = trade.grossPnl;
  if (trade.fee != null && trade.fee !== 0) row.fee = trade.fee;
  if (trade.funding != null && trade.funding !== 0) row.funding = trade.funding;
  const externalId = typeof trade.externalId === "string" ? trade.externalId.trim() : "";
  if (externalId) row.external_id = externalId;
  return row;
}
