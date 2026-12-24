/**
 * Full JSON Backup export helpers for TradeNote (v2.2.0).
 *
 * - Exports every account (active + archived), every payout, every trade across all accounts
 *   (via keyset paging matching useTradeStore safety invariants), and user preferences.
 * - Strictly excludes secrets, JWTs, API keys, session tokens, and user emails.
 * - Never silently exports a partial backup: any DB error, stalled cursor, or page-cap breach throws.
 */

import { rMultiple as computeRMultiple } from "@/lib/risk";
import type { Account, AccountRules } from "@/store/useAccountStore";
import type { AccountPayout } from "@/store/usePayoutStore";
import type { Trade, TradeResult, TradeSide } from "@/store/useTradeStore";
import type { UserPreferences } from "@/store/usePreferenceStore";

export const BACKUP_SCHEMA_VERSION = 1 as const;
export const BACKUP_APP_NAME = "TradeNote" as const;
export const BACKUP_PAGE_SIZE = 500;
export const BACKUP_MAX_PAGES = 1000;

const MISSING_TABLE_CODES: readonly string[] = ["42P01", "PGRST205"];

export interface BackupQueryError {
  code?: string | null;
  message?: string | null;
}

export interface BackupQueryResult {
  data: Record<string, unknown>[] | null;
  error?: BackupQueryError | null;
}

/** Structural subset of the Supabase PostgREST query builder (avoids direct @supabase/supabase-js import). */
export interface BackupQuery extends PromiseLike<BackupQueryResult> {
  eq(column: string, value: unknown): BackupQuery;
  or(filter: string): BackupQuery;
  order(column: string, options: { ascending: boolean }): BackupQuery;
  limit(n: number): PromiseLike<BackupQueryResult>;
}

export interface BackupSupabaseClient {
  from(table: string): {
    select(columns: string): BackupQuery;
  };
}

export class BackupExportError extends Error {
  readonly code: string;
  constructor(message: string, code = "BACKUP_EXPORT_FAILED") {
    super(message);
    this.name = "BackupExportError";
    this.code = code;
  }
}

export interface FullBackupPayload {
  schemaVersion: typeof BACKUP_SCHEMA_VERSION;
  app: typeof BACKUP_APP_NAME;
  exportedAt: string;
  counts: {
    accounts: number;
    payouts: number;
    trades: number;
  };
  accounts: Account[];
  payouts: AccountPayout[];
  trades: Trade[];
  preferences: UserPreferences | null;
}

export interface BuildFullBackupInput {
  accounts: readonly Account[];
  payouts: readonly AccountPayout[];
  trades: readonly Trade[];
  preferences: UserPreferences | null | undefined;
  exportedAt?: Date | string;
}

function normalizePurchaseCost(value: unknown): number {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Number(n.toFixed(2));
}

function storedRMultiple(pnl: number, risk: number | null): number | null {
  const r = computeRMultiple(pnl, risk);
  return r === null ? null : Number(r.toFixed(2));
}

function isMissingTableError(error: BackupQueryError | null | undefined): boolean {
  if (!error) return false;
  const code = typeof error.code === "string" ? error.code : "";
  if (MISSING_TABLE_CODES.includes(code)) return true;
  const msg = typeof error.message === "string" ? error.message.toLowerCase() : "";
  return msg.includes("account_payouts") && (msg.includes("does not exist") || msg.includes("could not find the table"));
}

function sanitizeAccountRules(rules: AccountRules | null | undefined): AccountRules {
  if (!rules || typeof rules !== "object") {
    return { trailingMaxDrawdown: 0 };
  }
  const clean: AccountRules = {
    trailingMaxDrawdown: Number(rules.trailingMaxDrawdown ?? 0),
  };
  if (rules.maxPositions !== undefined) clean.maxPositions = rules.maxPositions;
  if (rules.maxTradesPerDay !== undefined) clean.maxTradesPerDay = rules.maxTradesPerDay;
  if (Array.isArray(rules.quickAssets)) clean.quickAssets = [...rules.quickAssets];
  if (rules.drawdownMode !== undefined) clean.drawdownMode = rules.drawdownMode;
  if (rules.trailingLockMode !== undefined) clean.trailingLockMode = rules.trailingLockMode;
  if (rules.trailingLockOffset !== undefined) clean.trailingLockOffset = rules.trailingLockOffset;
  if (rules.consistencyPercent !== undefined) clean.consistencyPercent = rules.consistencyPercent;
  if (rules.consistencyResetOnPayout !== undefined) clean.consistencyResetOnPayout = rules.consistencyResetOnPayout;
  if (rules.profitTarget !== undefined) clean.profitTarget = rules.profitTarget;
  if (rules.dailyProfitTarget !== undefined) clean.dailyProfitTarget = rules.dailyProfitTarget;
  if (rules.dailyProfitTargetType !== undefined) clean.dailyProfitTargetType = rules.dailyProfitTargetType;
  if (rules.maxDailyLoss !== undefined) clean.maxDailyLoss = rules.maxDailyLoss;
  if (rules.maxDailyLossType !== undefined) clean.maxDailyLossType = rules.maxDailyLossType;
  if (rules.dailyLossBasis !== undefined) clean.dailyLossBasis = rules.dailyLossBasis;
  if (rules.dailyLossAlertThreshold !== undefined) clean.dailyLossAlertThreshold = rules.dailyLossAlertThreshold;
  if (rules.drawdownAlertThreshold !== undefined) clean.drawdownAlertThreshold = rules.drawdownAlertThreshold;
  if (rules.enableHardStop !== undefined) clean.enableHardStop = rules.enableHardStop;
  if (rules.defaultRiskType !== undefined) clean.defaultRiskType = rules.defaultRiskType;
  if (rules.defaultRiskValue !== undefined) clean.defaultRiskValue = rules.defaultRiskValue;
  if (rules.riskBase !== undefined) clean.riskBase = rules.riskBase;
  if (rules.resetTime !== undefined) clean.resetTime = rules.resetTime;
  if (rules.resetTz !== undefined) clean.resetTz = rules.resetTz;
  if (rules.archived !== undefined) clean.archived = rules.archived;
  if (rules.payoutProgram !== undefined) clean.payoutProgram = rules.payoutProgram;
  if (rules.profitSplit !== undefined) clean.profitSplit = rules.profitSplit;
  if (rules.brokerMatch !== undefined) clean.brokerMatch = { ...rules.brokerMatch };
  if (Array.isArray(rules.scaling)) clean.scaling = rules.scaling.map((tier) => ({ ...tier }));
  return clean;
}

function sanitizeAccount(account: Account): Account {
  return {
    id: String(account.id),
    name: String(account.name),
    type: String(account.type),
    initialBalance: Number(account.initialBalance),
    purchaseCost: normalizePurchaseCost(account.purchaseCost),
    rules: sanitizeAccountRules(account.rules),
  };
}

function sanitizePayout(payout: AccountPayout): AccountPayout {
  const clean: AccountPayout = {
    id: String(payout.id),
    accountId: String(payout.accountId),
    amount: Number(payout.amount),
    date: String(payout.date),
  };
  if (payout.note !== undefined) clean.note = payout.note;
  if (payout.createdAt !== undefined) clean.createdAt = payout.createdAt;
  return clean;
}

function sanitizeTrade(trade: Trade): Trade {
  const clean: Trade = {
    id: String(trade.id),
    accountId: String(trade.accountId),
    asset: String(trade.asset),
    lotSize: Number(trade.lotSize),
    pnl: Number(trade.pnl),
    result: trade.result,
    setup: String(trade.setup),
    confluences: Array.isArray(trade.confluences) ? [...trade.confluences] : [],
    emotion: String(trade.emotion),
    mistake: String(trade.mistake),
    notes: trade.notes ?? "",
    date: String(trade.date),
    riskAmount: trade.riskAmount ?? null,
    rMultiple: trade.rMultiple ?? null,
    riskIsEstimated: trade.riskIsEstimated === true,
  };
  if (trade.screenshotPath !== undefined) clean.screenshotPath = trade.screenshotPath;
  if (trade.session !== undefined) clean.session = trade.session;
  if (trade.checklistResults !== undefined) clean.checklistResults = { ...trade.checklistResults };
  if (trade.side !== undefined) clean.side = trade.side;
  if (trade.grossPnl !== undefined) clean.grossPnl = trade.grossPnl;
  if (trade.fee !== undefined) clean.fee = trade.fee;
  if (trade.funding !== undefined) clean.funding = trade.funding;
  if (trade.externalId !== undefined) clean.externalId = trade.externalId;
  return clean;
}

function sanitizePreferences(preferences: UserPreferences | null | undefined): UserPreferences | null {
  if (!preferences || typeof preferences !== "object") return null;
  const clean: UserPreferences = {
    timezone: String(preferences.timezone || "UTC"),
    baseCurrency: String(preferences.baseCurrency || "USD"),
    psychologyTags: Array.isArray(preferences.psychologyTags) ? [...preferences.psychologyTags] : [],
    mistakeTags: Array.isArray(preferences.mistakeTags) ? [...preferences.mistakeTags] : [],
    confluenceTags: Array.isArray(preferences.confluenceTags) ? [...preferences.confluenceTags] : [],
    privacyMode: Boolean(preferences.privacyMode),
    theme: String(preferences.theme || "dark"),
  };
  if (preferences.displayName !== undefined) clean.displayName = preferences.displayName;
  if (preferences.avatarUrl !== undefined) clean.avatarUrl = preferences.avatarUrl;
  return clean;
}

function mapBackupTradeRow(row: Record<string, unknown>): Trade {
  const pnl = Number(row.pnl);
  const riskAmount = row.risk_amount != null ? Number(row.risk_amount) : null;
  const rMultiple =
    riskAmount != null
      ? row.r_multiple != null
        ? Number(row.r_multiple)
        : storedRMultiple(pnl, riskAmount)
      : null;
  const side: TradeSide | null = row.side === "Long" || row.side === "Short" ? row.side : null;
  const grossPnl = row.gross_pnl != null && Number.isFinite(Number(row.gross_pnl)) ? Number(row.gross_pnl) : null;
  const fee = row.fee != null && Number.isFinite(Number(row.fee)) ? Number(row.fee) : 0;
  const funding = row.funding != null && Number.isFinite(Number(row.funding)) ? Number(row.funding) : 0;
  const rawExternalId = typeof row.external_id === "string" ? row.external_id.trim() : "";

  return {
    id: String(row.id),
    accountId: String(row.account_id),
    asset: String(row.asset ?? ""),
    lotSize: Number(row.lot_size),
    pnl,
    result: row.result as TradeResult,
    setup: String(row.setup ?? ""),
    confluences: Array.isArray(row.confluences) ? (row.confluences as string[]) : [],
    emotion: String(row.emotion ?? ""),
    mistake: String(row.mistake ?? ""),
    notes: typeof row.notes === "string" ? row.notes : "",
    screenshotPath: typeof row.screenshot_path === "string" ? row.screenshot_path : undefined,
    date: String(row.date),
    riskAmount,
    rMultiple,
    riskIsEstimated: row.risk_is_estimated === true,
    side,
    grossPnl,
    fee,
    funding,
    externalId: rawExternalId !== "" ? rawExternalId : null,
    session: typeof row.session === "string" && row.session ? row.session : "New York",
    checklistResults:
      row.checklist_results && typeof row.checklist_results === "object"
        ? (row.checklist_results as Record<string, boolean>)
        : {},
  };
}

function mapBackupAccountRow(row: Record<string, unknown>): Account {
  return sanitizeAccount({
    id: String(row.id),
    name: String(row.name ?? ""),
    type: String(row.type ?? ""),
    initialBalance: Number(row.initial_balance),
    purchaseCost: normalizePurchaseCost(row.purchase_cost),
    rules:
      row.rules && typeof row.rules === "object"
        ? (row.rules as AccountRules)
        : { trailingMaxDrawdown: 0 },
  });
}

function mapBackupPayoutRow(row: Record<string, unknown>): AccountPayout {
  return sanitizePayout({
    id: String(row.id),
    accountId: String(row.account_id),
    amount: Number(row.amount),
    date: String(row.date),
    note: typeof row.note === "string" && row.note.trim() !== "" ? row.note : undefined,
    createdAt: row.created_at ? String(row.created_at) : undefined,
  });
}

/**
 * Builds a deterministic, secret-free JSON backup payload containing all user accounts,
 * payouts, trades, and preferences.
 */
export function buildFullBackupPayload({
  accounts,
  payouts,
  trades,
  preferences,
  exportedAt,
}: BuildFullBackupInput): FullBackupPayload {
  const cleanAccounts = accounts.map(sanitizeAccount);
  const cleanPayouts = payouts.map(sanitizePayout);
  const cleanTrades = trades.map(sanitizeTrade);
  const cleanPreferences = sanitizePreferences(preferences);

  let isoTimestamp: string;
  if (typeof exportedAt === "string" && exportedAt.trim() !== "") {
    isoTimestamp = exportedAt;
  } else if (exportedAt instanceof Date && !Number.isNaN(exportedAt.getTime())) {
    isoTimestamp = exportedAt.toISOString();
  } else {
    isoTimestamp = new Date().toISOString();
  }

  return {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    app: BACKUP_APP_NAME,
    exportedAt: isoTimestamp,
    counts: {
      accounts: cleanAccounts.length,
      payouts: cleanPayouts.length,
      trades: cleanTrades.length,
    },
    accounts: cleanAccounts,
    payouts: cleanPayouts,
    trades: cleanTrades,
    preferences: cleanPreferences,
  };
}

/**
 * Fetches EVERY trade owned by `userId` across ALL accounts (active + archived) using
 * keyset paging `(date DESC, id DESC)` with `PAGE_SIZE = 500`.
 * Stops only on an empty page; throws on DB error, stalled cursor, or page cap breach.
 */
export async function fetchAllUserTradesForBackup(
  supabaseClient: BackupSupabaseClient,
  userId: string,
): Promise<Trade[]> {
  if (!userId || !userId.trim()) {
    throw new BackupExportError("Missing userId for trades backup", "INVALID_USER");
  }

  const loaded = new Map<string, Trade>();
  let cursor: { date: string; id: string } | null = null;

  for (let page = 0; page < BACKUP_MAX_PAGES; page++) {
    let query = supabaseClient.from("trades").select("*").eq("user_id", userId);
    if (cursor) {
      query = query.or(`date.lt."${cursor.date}",and(date.eq."${cursor.date}",id.lt.${cursor.id})`);
    }
    const { data, error } = await query
      .order("date", { ascending: false })
      .order("id", { ascending: false })
      .limit(BACKUP_PAGE_SIZE);

    if (error || !data) {
      const code = error?.code ? String(error.code) : "TRADES_QUERY_FAILED";
      const message = error?.message ? String(error.message) : "Failed to fetch trades for backup";
      throw new BackupExportError(message, code);
    }

    if (data.length === 0) {
      return [...loaded.values()];
    }

    for (const row of data) {
      const trade = mapBackupTradeRow(row);
      loaded.set(trade.id, trade);
    }

    const last = data[data.length - 1];
    const next = { date: String(last.date), id: String(last.id) };
    if (cursor && cursor.date === next.date && cursor.id === next.id) {
      throw new BackupExportError("Trades backup cursor stalled", "STALLED");
    }
    cursor = next;
  }

  throw new BackupExportError("Trades backup exceeded maximum page limit", "TRUNCATED");
}

/** Fetches all accounts (active + archived) for `userId`. Throws on DB error. */
export async function fetchAllUserAccountsForBackup(
  supabaseClient: BackupSupabaseClient,
  userId: string,
): Promise<Account[]> {
  if (!userId || !userId.trim()) {
    throw new BackupExportError("Missing userId for accounts backup", "INVALID_USER");
  }

  const { data, error } = await supabaseClient
    .from("accounts")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: true });

  if (error || !data) {
    const code = error?.code ? String(error.code) : "ACCOUNTS_QUERY_FAILED";
    const message = error?.message ? String(error.message) : "Failed to fetch accounts for backup";
    throw new BackupExportError(message, code);
  }

  return data.map(mapBackupAccountRow);
}

/**
 * Fetches all payouts across all accounts for `userId` using keyset paging `(date DESC, id DESC)`.
 * Returns `[]` only if `account_payouts` table does not exist yet (pre-patch 110); throws on any other error.
 */
export async function fetchAllUserPayoutsForBackup(
  supabaseClient: BackupSupabaseClient,
  userId: string,
): Promise<AccountPayout[]> {
  if (!userId || !userId.trim()) {
    throw new BackupExportError("Missing userId for payouts backup", "INVALID_USER");
  }

  const loaded = new Map<string, AccountPayout>();
  let cursor: { date: string; id: string } | null = null;

  for (let page = 0; page < BACKUP_MAX_PAGES; page++) {
    let query = supabaseClient
      .from("account_payouts")
      .select("id, account_id, amount, date, note, created_at")
      .eq("user_id", userId);
    if (cursor) {
      query = query.or(`date.lt."${cursor.date}",and(date.eq."${cursor.date}",id.lt.${cursor.id})`);
    }
    const { data, error } = await query
      .order("date", { ascending: false })
      .order("id", { ascending: false })
      .limit(BACKUP_PAGE_SIZE);

    if (error) {
      if (isMissingTableError(error)) return [];
      const code = error.code ? String(error.code) : "PAYOUTS_QUERY_FAILED";
      const message = error.message ? String(error.message) : "Failed to fetch payouts for backup";
      throw new BackupExportError(message, code);
    }

    if (!data) {
      throw new BackupExportError("Failed to fetch payouts for backup", "PAYOUTS_QUERY_FAILED");
    }

    if (data.length === 0) {
      return [...loaded.values()];
    }

    for (const row of data) {
      const payout = mapBackupPayoutRow(row);
      loaded.set(payout.id, payout);
    }

    const last = data[data.length - 1];
    const next = { date: String(last.date), id: String(last.id) };
    if (cursor && cursor.date === next.date && cursor.id === next.id) {
      throw new BackupExportError("Payouts backup cursor stalled", "STALLED");
    }
    cursor = next;
  }

  throw new BackupExportError("Payouts backup exceeded maximum page limit", "TRUNCATED");
}

/** Formats the backup download filename as `tradenote-backup-YYYY-MM-DD.json` (UTC date). */
export function formatBackupFilename(date: Date = new Date()): string {
  const safeDate = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const yyyy = safeDate.getUTCFullYear();
  const mm = String(safeDate.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(safeDate.getUTCDate()).padStart(2, "0");
  return `tradenote-backup-${yyyy}-${mm}-${dd}.json`;
}

/** Triggers a browser download of the serialized full backup JSON file. */
export function downloadBackupJson(payload: FullBackupPayload, date: Date = new Date()): string {
  const filename = formatBackupFilename(date);
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: "application/json;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  return filename;
}
