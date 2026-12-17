import { create } from 'zustand';
import { supabase } from '@/lib/supabase';
import { useAuthStore } from './useAuthStore';
import { useAccountStore } from './useAccountStore';
import { usePreferenceStore } from './usePreferenceStore';
import { compressScreenshot } from '@/lib/imageCompressor';
import { SCREENSHOT_BUCKET, buildScreenshotPath } from '@/lib/screenshotStorage';
import { rMultiple as computeRMultiple } from '@/lib/risk';
import { assertMutationAllowed, effectiveLimit, HardStopError, type HardStopTrade } from '@/lib/hardStop';
import { serverHardStopHint, toServerHardStopError } from '@/lib/hardStopServerError';
import { defaultQueueStore, enqueueOrphanPaths, removeOrQueueStorageObjects } from '@/lib/orphanScreenshots';

// The Hard Stop error lives in the pure lib (E-3); re-exported for the forms.
export { HardStopError } from '@/lib/hardStop';

export type TradeResult = "Win" | "Loss" | "Break Even";
export type TradeSide = "Long" | "Short";
export type SetupTag = string;
export type EmotionTag = string;
export type MistakeTag = string;

export interface Trade {
  id: string;
  accountId: string;
  asset: string;
  lotSize: number;
  pnl: number;
  result: TradeResult;
  setup: SetupTag;
  confluences: string[];
  emotion: EmotionTag;
  mistake: MistakeTag;
  notes: string;
  /** Storage path `{userId}/...` in the private bucket; source of truth for display + GC. */
  screenshotPath?: string;
  date: string;
  /** Risk in $ for this trade; null = no risk set (never a 500/1R fallback). */
  riskAmount: number | null;
  /** Stored R-multiple; null = unrated (no risk). */
  rMultiple: number | null;
  /** true = legacy 500 risk flagged by patch 031 until the user confirms/corrects it. */
  riskIsEstimated: boolean;
  session?: string;
  checklistResults?: Record<string, boolean>;
  /** Optional direction (patch 111): "Long" | "Short" | null. */
  side?: TradeSide | null;
  /** Optional Gross PnL before fee/funding (patch 111). null = Net PnL entered directly. */
  grossPnl?: number | null;
  /** Execution fee / commission (>= 0, patch 111). Defaults to 0. */
  fee?: number;
  /** Funding / swap (+ received, - paid, patch 111). Defaults to 0. */
  funding?: number;
  /** Optional external/broker ID for CSV import deduplication (patch 112). */
  externalId?: string | null;
}

export interface ImportTradesResult {
  insertedCount: number;
  skippedDuplicateCount: number;
  skippedLockedCount: number;
  errorCount: number;
}

export interface BulkUpdateTradesPatch {
  mistake?: MistakeTag;
  emotion?: EmotionTag;
  riskAmount?: number | null;
}

export interface BulkUpdateTradesResult {
  updatedCount: number;
  skippedLockedCount: number;
  errorCount: number;
}

export interface BulkDeleteTradesResult {
  deletedCount: number;
  skippedLockedCount: number;
  errorCount: number;
}

/** Fields the caller may send when creating a trade; R-multiple and the flag are derived by the store. */
export type NewTradeInput = Omit<Trade, 'id' | 'date' | 'riskAmount' | 'rMultiple' | 'riskIsEstimated'> & {
  riskAmount?: number | null;
  screenshotFile?: File | Blob | string;
  date?: string;
};

export type TradeUpdateInput = Partial<Omit<Trade, 'id' | 'screenshotPath' | 'rMultiple'>> & {
  screenshotFile?: File | Blob | string | null;
};

/** Save failure surfaced to the forms (no silent partial save). `detail` = DB code + truncated message only. */
export class SaveTradeError extends Error {
  readonly code = 'SAVE_FAILED' as const;
  readonly detail: string;
  constructor(detail: string) {
    super(`SAVE_FAILED: ${detail}`);
    this.name = 'SaveTradeError';
    this.detail = detail;
  }
}

const SAVE_ERROR_MESSAGE_MAX = 120;

function toSaveTradeError(error: { code?: string | null; message?: string | null } | null | undefined): SaveTradeError {
  const code = error?.code ? String(error.code) : 'UNKNOWN';
  const message = error?.message ? String(error.message).slice(0, SAVE_ERROR_MESSAGE_MAX) : '';
  return new SaveTradeError(message ? `${code}: ${message}` : code);
}

/** The ONE mapper for the estimated flag: COALESCE(risk_is_estimated, false). */
export function toRiskIsEstimated(value: unknown): boolean {
  return value === true;
}

/** Stored R-multiple, rounded to 2 decimals like legacy rows; null when unrated. */
function storedRMultiple(pnl: number, risk: number | null): number | null {
  const r = computeRMultiple(pnl, risk);
  return r === null ? null : Number(r.toFixed(2));
}

/** DB row -> side & cost fields of a Trade (patch 111; safe on pre-111 DB rows). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapSideAndCostFields(d: any): Pick<Trade, 'side' | 'grossPnl' | 'fee' | 'funding'> {
  const side: TradeSide | null = d.side === 'Long' || d.side === 'Short' ? d.side : null;
  const grossPnl = d.gross_pnl != null && Number.isFinite(Number(d.gross_pnl)) ? Number(d.gross_pnl) : null;
  const fee = d.fee != null && Number.isFinite(Number(d.fee)) ? Number(d.fee) : 0;
  const funding = d.funding != null && Number.isFinite(Number(d.funding)) ? Number(d.funding) : 0;
  return { side, grossPnl, fee, funding };
}

const PATCH_111_COLUMNS = ['side', 'gross_pnl', 'fee', 'funding'] as const;
const PATCH_111_COL_RE = /\b(side|gross_pnl|fee|funding)\b/i;
const PATCH_112_COL_RE = /\bexternal_id\b/i;

/** True ONLY when DB rejects an insert/update specifically because patch 111 columns are not installed yet. */
function isMissingPatch111ColumnError(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code ?? '');
  if (code !== 'PGRST204' && code !== '42703') return false;
  return PATCH_111_COL_RE.test(String(error.message ?? ''));
}

/** True ONLY when DB rejects a query/insert specifically because patch 112 (`external_id`) is not installed yet. */
function isMissingPatch112ColumnError(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code ?? '');
  if (code !== 'PGRST204' && code !== '42703') return false;
  return PATCH_112_COL_RE.test(String(error.message ?? ''));
}

function stripPatch111Columns(payload: Record<string, unknown>): Record<string, unknown> {
  const next = { ...payload };
  for (const col of PATCH_111_COLUMNS) delete next[col];
  return next;
}

function stripPatch112Columns(payload: Record<string, unknown>): Record<string, unknown> {
  const next = { ...payload };
  delete next.external_id;
  return next;
}

function normalizeExternalId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function isUniqueViolationError(error: { code?: string | null } | null | undefined): boolean {
  return String(error?.code ?? '') === '23505';
}

export const IMPORT_CHUNK_SIZE = 200;

/** DB row -> risk fields of a Trade (no 500 fallback). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapRiskFields(d: any): Pick<Trade, 'riskAmount' | 'rMultiple' | 'riskIsEstimated'> {
  const riskAmount = d.risk_amount != null ? Number(d.risk_amount) : null;
  // No risk -> unrated: a stale stored r_multiple is never surfaced without its risk (F-6).
  const rMultiple = riskAmount != null
    ? (d.r_multiple != null ? Number(d.r_multiple) : storedRMultiple(Number(d.pnl), riskAmount))
    : null;
  return { riskAmount, rMultiple, riskIsEstimated: toRiskIsEstimated(d.risk_is_estimated) };
}

/** Upper bound on rows read by the Hard Stop window select (one account-day is far below this). */
const HARD_STOP_FETCH_LIMIT = 2000;
/** Window around `now` that covers the previous, current and next trading day for any zone/reset. */
const HARD_STOP_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * Trades needed to judge the Hard Stop of `accountIds` (D-2 / E-8). The active account's trades
 * come from the store; other accounts are read with ONE bounded read-only select. Any fetch
 * failure returns null = fail OPEN (the caller skips the client guard; P5 enforces server-side).
 */
export async function loadHardStopTrades(accountIds: readonly string[], now: Date = new Date()): Promise<HardStopTrade[] | null> {
  const activeId = useAccountStore.getState().activeAccountId;
  const local: HardStopTrade[] = activeId && accountIds.includes(activeId)
    ? useTradeStore.getState().trades.filter(t => t.accountId === activeId)
    : [];
  const remote = accountIds.filter(id => id !== activeId);
  if (remote.length === 0) return local;
  try {
    const { data, error } = await supabase
      .from('trades')
      .select('id, account_id, pnl, date')
      .in('account_id', remote)
      .gte('date', new Date(now.getTime() - HARD_STOP_WINDOW_MS).toISOString())
      .lte('date', new Date(now.getTime() + HARD_STOP_WINDOW_MS).toISOString())
      .limit(HARD_STOP_FETCH_LIMIT);
    if (error) {
      console.warn('[hardStop] could not read trades for the lock check; skipping the client guard:', error.code);
      return null;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = (data ?? []).map((d: any) => ({ id: d.id, accountId: d.account_id, pnl: Number(d.pnl), date: d.date }));
    return [...local, ...rows];
  } catch (err) {
    console.warn('[hardStop] could not read trades for the lock check; skipping the client guard:', err);
    return null;
  }
}

function hardStopPrefs() {
  const { preferences, prefsLoaded } = usePreferenceStore.getState();
  return { tz: preferences?.timezone ?? null, prefsLoaded };
}

/**
 * Hard Stop guard (P4 client convenience guard, D-2/D-14): runs FIRST in add/update/delete.
 */
async function guardHardStop(
  op: 'add' | 'update' | 'delete',
  accountId: string | undefined,
  before: Trade | undefined,
  after: Record<string, unknown> | undefined,
): Promise<void> {
  if (!accountId) return;
  const account = useAccountStore.getState().accounts.find(a => a.id === accountId);
  if (!account || effectiveLimit(account.rules, account.initialBalance) === null) return;
  const trades = await loadHardStopTrades([accountId]);
  if (!trades) return;
  const decision = assertMutationAllowed({ op, accountId, account, before, after, trades, now: new Date(), ...hardStopPrefs() });
  if (!decision.allowed) {
    const ev = decision.evaluation;
    throw new HardStopError('HARD_STOP', { dayKey: ev.dayKey, lossToday: ev.lossToday, limit: ev.limit });
  }
}

/**
 * P6 (E17 MAJOR-1): roll back a freshly uploaded image after a failed write. Remove it now only
 * when the error carries a non-empty DB/PostgREST code (definitive rejection, incl. P0001
 * HARD_STOP). A code-less error (network/timeout) is ambiguous - the row may have been committed -
 * so the path is queued instead; retryOrphanQueue re-checks "not referenced" before removing.
 */
async function rollbackUploadedScreenshot(
  userId: string | undefined,
  path: string,
  error: { code?: string | null } | null | undefined,
): Promise<void> {
  const definitive = typeof error?.code === 'string' && error.code.trim() !== '';
  if (definitive) {
    await removeScreenshotsOrQueue(userId, [path]);
    return;
  }
  if (userId) enqueueOrphanPaths(defaultQueueStore(), userId, [path]);
}

/**
 * P6: remove screenshots AFTER the DB write decided their fate. Checks `{ error }` (remove() does
 * not throw on failure); failed paths go to the per-user orphan queue. Never throws.
 * L2a: thin wrapper over the shared `removeOrQueueStorageObjects` (also used by useAccountStore).
 */
async function removeScreenshotsOrQueue(userId: string | undefined, paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const { failedPaths } = await removeOrQueueStorageObjects(supabase.storage.from(SCREENSHOT_BUCKET), defaultQueueStore(), userId, paths);
  if (failedPaths.length > 0) console.warn('Could not remove screenshot(s) from storage; queued for cleanup:', failedPaths.length);
}

/** P6: keyset page size; correctness does not depend on the server max_rows (stops on an EMPTY page). */
export const TRADES_PAGE_SIZE = 500;
/** Safety cap on pages so a misbehaving backend cannot loop forever; hitting it sets loadError 'TRUNCATED'. */
export const TRADES_MAX_PAGES = 400;

/** Load error codes: 'TRUNCATED' (page cap hit), 'STALLED' (cursor did not advance) or the DB error code. */
export type TradesLoadError = string;

/** DB row -> Trade (single mapper for fetch). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapTradeRow(d: any): Trade {
  return {
    id: d.id,
    accountId: d.account_id,
    asset: d.asset,
    lotSize: d.lot_size,
    pnl: d.pnl,
    result: d.result,
    setup: d.setup,
    confluences: d.confluences || [],
    emotion: d.emotion,
    mistake: d.mistake,
    notes: d.notes,
    screenshotPath: d.screenshot_path ?? undefined,
    date: d.date,
    ...mapRiskFields(d),
    ...mapSideAndCostFields(d),
    externalId: normalizeExternalId(d.external_id),
    session: d.session || 'New York',
    checklistResults: d.checklist_results || {},
  };
}

/**
 * Keyset cursor `(date, id) < (lastDate, lastId)` for `date desc, id desc`. The date is the RAW
 * string of the last row (never re-formatted through Date: microseconds/offset stay exact).
 */
export function keysetFilter(lastDate: string, lastId: string): string {
  return `date.lt."${lastDate}",and(date.eq."${lastDate}",id.lt.${lastId})`;
}

/** Session token: a newer fetchTrades call makes late pages of an older call no-ops. */
let tradesFetchToken = 0;
/** Ids inserted by addTrade while a load is running (merged into the loaded list, de-duplicated). */
const addedDuringLoad = new Map<string, Trade>();

interface TradeState {
  trades: Trade[];
  isLoading: boolean;
  /** P6: true while pages after the first are being read. */
  isLoadingMore: boolean;
  /** P6: null, 'TRUNCATED', 'STALLED' or a DB error code; set when the full history is NOT loaded. */
  loadError: TradesLoadError | null;
  /** P6: true only after a load finished with every page (false before the first load and on error). */
  isFullyLoaded: boolean;
  /** P6: account whose full history `trades` holds (null until a load succeeded). */
  loadedAccountId: string | null;
  fetchTrades: (accountId: string) => Promise<void>;
  addTrade: (trade: NewTradeInput) => Promise<void>;
  importTrades: (accountId: string, items: NewTradeInput[]) => Promise<ImportTradesResult>;
  updateTrade: (id: string, updates: TradeUpdateInput) => Promise<void>;
  deleteTrade: (id: string) => Promise<void>;
  bulkUpdateTrades: (ids: readonly string[], patch: BulkUpdateTradesPatch) => Promise<BulkUpdateTradesResult>;
  bulkDeleteTrades: (ids: readonly string[]) => Promise<BulkDeleteTradesResult>;
}

/** P6 gate: the full history of `accountId` is loaded (totals / AI Coach / simulator / rename count are exact). */
export function isHistoryReady(
  state: Pick<TradeState, 'isLoading' | 'loadError' | 'isFullyLoaded' | 'loadedAccountId'>,
  accountId: string | null | undefined,
): boolean {
  return !!accountId && !state.isLoading && !state.loadError && state.isFullyLoaded && state.loadedAccountId === accountId;
}

export const useTradeStore = create<TradeState>((set, get) => ({
  trades: [],
  isLoading: false,
  isLoadingMore: false,
  loadError: null,
  isFullyLoaded: false,
  loadedAccountId: null,

  fetchTrades: async (accountId: string) => {
    const user = useAuthStore.getState().user;
    if (!user || !accountId) return;

    const token = ++tradesFetchToken;
    addedDuringLoad.clear();
    set({ isLoading: true, isLoadingMore: false, loadError: null, isFullyLoaded: false });

    // P6 keyset (date desc, id desc): stop on an EMPTY page, so a server max_rows below the page
    // size cannot truncate silently. Rows are kept in a Map (de-dup by id).
    const loaded = new Map<string, Trade>();
    let loadError: TradesLoadError | null = null;
    let complete = false;
    let cursor: { date: string; id: string } | null = null;
    for (let page = 0; page < TRADES_MAX_PAGES; page++) {
      if (page === 1) set({ isLoadingMore: true });
      let query = supabase.from('trades').select('*').eq('account_id', accountId);
      if (cursor) query = query.or(keysetFilter(cursor.date, cursor.id));
      const res = await query
        .order('date', { ascending: false })
        .order('id', { ascending: false })
        .limit(TRADES_PAGE_SIZE);
      if (token !== tradesFetchToken) return; // a newer load (e.g. account switch) owns the state
      if (res.error) {
        console.error('Error fetching trades:', res.error);
        loadError = res.error.code ? String(res.error.code) : 'UNKNOWN';
        break;
      }
      const rows = res.data ?? [];
      if (rows.length === 0) { complete = true; break; }
      for (const row of rows) loaded.set(String(row.id), mapTradeRow(row));
      const last = rows[rows.length - 1];
      const next = { date: String(last.date), id: String(last.id) };
      if (cursor && cursor.date === next.date && cursor.id === next.id) {
        loadError = 'STALLED';
        break;
      }
      cursor = next;
    }
    if (!complete && !loadError) loadError = 'TRUNCATED';

    // Trades inserted while loading are kept (de-duplicated by id).
    const added = [...addedDuringLoad.values()].filter(t => t.accountId === accountId && !loaded.has(t.id));
    addedDuringLoad.clear();
    // Success: set ONCE after all pages. Error: the loaded rows of THIS account only (never another
    // account's list); a first-page error therefore leaves `trades` empty for this account.
    set({
      trades: [...added, ...loaded.values()],
      isLoading: false,
      isLoadingMore: false,
      loadError,
      isFullyLoaded: loadError === null,
      loadedAccountId: loadError === null ? accountId : null,
    });
  },

  addTrade: async (trade) => {
    const user = useAuthStore.getState().user;
    if (!user) return;

    // --- Hard Stop guard (FIRST, before any upload/insert) ---
    await guardHardStop('add', trade.accountId, undefined, {
      accountId: trade.accountId,
      pnl: trade.pnl,
      date: trade.date,
    });

    let finalScreenshotPath: string | null = null;

    // Upload image to the private bucket with WebP compression (unique path, no upsert)
    if (trade.screenshotFile && typeof trade.screenshotFile === 'string' && trade.screenshotFile.startsWith('data:image')) {
      const compressed = await compressScreenshot(trade.screenshotFile);
      const filename = buildScreenshotPath(user.id, compressed.extension);

      const { data: uploadData, error: uploadError } = await supabase.storage
        .from(SCREENSHOT_BUCKET)
        .upload(filename, compressed.blob, {
          contentType: compressed.contentType,
          upsert: false
        });

      if (uploadError || !uploadData) {
        // P6: never save the trade silently without its image.
        console.error('Upload error:', uploadError);
        throw new SaveTradeError('SCREENSHOT_UPLOAD_FAILED');
      }
      finalScreenshotPath = filename;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const insertPayload: any = {
      user_id: user.id,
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
      screenshot_path: finalScreenshotPath
    };

    // P3: explicit nulls (never undefined / never a 500 fallback); new rows are never "estimated".
    const riskAmount = trade.riskAmount != null && trade.riskAmount > 0 ? trade.riskAmount : null;
    insertPayload.risk_amount = riskAmount ?? null;
    insertPayload.r_multiple = storedRMultiple(trade.pnl, riskAmount);
    insertPayload.risk_is_estimated = false;
    if (trade.session !== undefined) insertPayload.session = trade.session;
    if (trade.checklistResults !== undefined) insertPayload.checklist_results = trade.checklistResults;
    if (trade.date) insertPayload.date = trade.date;
    // Patch 111 optional columns: only send when non-default so pre-111 DBs work on first try for normal logs.
    if (trade.side === 'Long' || trade.side === 'Short') insertPayload.side = trade.side;
    if (trade.grossPnl != null) insertPayload.gross_pnl = trade.grossPnl;
    if (trade.fee != null && trade.fee !== 0) insertPayload.fee = trade.fee;
    if (trade.funding != null && trade.funding !== 0) insertPayload.funding = trade.funding;
    const normalizedExternalId = normalizeExternalId(trade.externalId);
    if (normalizedExternalId) insertPayload.external_id = normalizedExternalId;

    // Single insert for core columns; fallback strips ONLY patch-111/112 columns if DB has not applied those patches yet.
    let currentPayload: Record<string, unknown> = insertPayload;
    let { data, error: insertError } = await supabase
      .from('trades')
      .insert([currentPayload])
      .select()
      .single();

    for (let attempt = 0; attempt < 2 && insertError; attempt++) {
      if (isMissingPatch111ColumnError(insertError)) {
        console.warn('[trades] patch 111 columns missing in DB; retrying insert without side/cost columns.');
        currentPayload = stripPatch111Columns(currentPayload);
      } else if (isMissingPatch112ColumnError(insertError)) {
        console.warn('[trades] patch 112 external_id column missing in DB; retrying insert without external_id.');
        currentPayload = stripPatch112Columns(currentPayload);
      } else {
        break;
      }
      const retry = await supabase
        .from('trades')
        .insert([currentPayload])
        .select()
        .single();
      data = retry.data;
      insertError = retry.error;
    }

    if (insertError) {
      console.error('Error adding trade:', insertError.code, insertError.message);
      // P6: definitive rejection (incl. server HARD_STOP) -> remove the upload; code-less error -> queue it.
      if (finalScreenshotPath) await rollbackUploadedScreenshot(user.id, finalScreenshotPath, insertError);
      // P5: server Hard Stop (P0001 + HINT HARD_STOP) -> HardStopError; HARD_STOP_CONFIG_LOCKED passes through.
      const serverStop = toServerHardStopError(insertError);
      if (serverStop) throw serverStop;
      if (serverHardStopHint(insertError) === 'HARD_STOP_CONFIG_LOCKED') throw insertError;
      throw toSaveTradeError(insertError);
    }

    if (data) {
      const newTrade: Trade = {
        id: data.id,
        accountId: data.account_id,
        asset: data.asset,
        lotSize: data.lot_size,
        pnl: data.pnl,
        result: data.result as TradeResult,
        setup: data.setup as SetupTag,
        confluences: data.confluences || [],
        emotion: data.emotion as EmotionTag,
        mistake: data.mistake as MistakeTag,
        notes: data.notes,
        screenshotPath: data.screenshot_path ?? undefined,
        date: data.date,
        ...mapRiskFields(data),
        ...mapSideAndCostFields(data),
        externalId: normalizeExternalId(data.external_id),
        session: trade.session || 'New York',
        checklistResults: trade.checklistResults || {},
      };
      
      if (useTradeStore.getState().isLoading) addedDuringLoad.set(newTrade.id, newTrade);
      set(state => ({
        trades: [newTrade, ...state.trades.filter(t => t.id !== newTrade.id)]
      }));
    }
  },

  importTrades: async (accountId, items) => {
    const empty: ImportTradesResult = {
      insertedCount: 0,
      skippedDuplicateCount: 0,
      skippedLockedCount: 0,
      errorCount: 0,
    };
    const user = useAuthStore.getState().user;
    if (!user || !accountId || items.length === 0) return empty;

    // 1. Collect known externalIds for this account (local store + DB lookup when history isn't fully loaded).
    const seenExternalIds = new Set<string>();
    for (const existing of get().trades) {
      if (existing.accountId === accountId) {
        const ext = normalizeExternalId(existing.externalId);
        if (ext) seenExternalIds.add(ext);
      }
    }

    const candidateExternalIds = Array.from(
      new Set(items.map((item) => normalizeExternalId(item.externalId)).filter((v): v is string => v !== null)),
    );

    if (candidateExternalIds.length > 0 && !isHistoryReady(get(), accountId)) {
      for (let i = 0; i < candidateExternalIds.length; i += IMPORT_CHUNK_SIZE) {
        const idChunk = candidateExternalIds.slice(i, i + IMPORT_CHUNK_SIZE);
        try {
          const { data, error } = await supabase
            .from('trades')
            .select('external_id')
            .eq('account_id', accountId)
            .in('external_id', idChunk)
            .limit(idChunk.length);
          if (!error && Array.isArray(data)) {
            for (const row of data) {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const ext = normalizeExternalId((row as any).external_id);
              if (ext) seenExternalIds.add(ext);
            }
          }
        } catch {
          // Best effort when pre-112 DB or mock does not support external_id select.
        }
      }
    }

    // 2. Deduplicate against existing account trades and within the incoming batch.
    let skippedDuplicateCount = 0;
    const deduped: NewTradeInput[] = [];
    for (const item of items) {
      const ext = normalizeExternalId(item.externalId);
      if (ext) {
        if (seenExternalIds.has(ext)) {
          skippedDuplicateCount += 1;
          continue;
        }
        seenExternalIds.add(ext);
      }
      deduped.push(item);
    }

    // 3. Per-trade Hard Stop check (allows past-day trades even when today is locked).
    let skippedLockedCount = 0;
    const account = useAccountStore.getState().accounts.find((a) => a.id === accountId);
    const hasHardStop = !!account && effectiveLimit(account.rules, account.initialBalance) !== null;
    const hardStopTrades = hasHardStop ? await loadHardStopTrades([accountId]) : null;
    const simTrades: HardStopTrade[] | null = hardStopTrades ? [...hardStopTrades] : null;
    const now = new Date();
    const prefs = hardStopPrefs();

    const allowedItems: NewTradeInput[] = [];
    for (const item of deduped) {
      if (account && simTrades !== null) {
        const decision = assertMutationAllowed({
          op: 'add',
          accountId,
          account,
          after: { accountId, pnl: item.pnl, date: item.date },
          trades: simTrades,
          now,
          ...prefs,
        });
        if (!decision.allowed) {
          skippedLockedCount += 1;
          continue;
        }
        simTrades.push({
          accountId,
          pnl: item.pnl,
          date: item.date || now.toISOString(),
        });
      }
      allowedItems.push(item);
    }

    if (allowedItems.length === 0) {
      return { insertedCount: 0, skippedDuplicateCount, skippedLockedCount, errorCount: 0 };
    }

    // 4. Chunked batch insert (uniform keys per chunk for PostgREST).
    let strip111 = false;
    let strip112 = false;
    const insertedTrades: Trade[] = [];
    let errorCount = 0;

    const buildChunkRows = (slice: NewTradeInput[]): Record<string, unknown>[] => {
      const includePatch111 =
        !strip111 &&
        slice.some(
          (t) =>
            t.side === 'Long' ||
            t.side === 'Short' ||
            t.grossPnl != null ||
            (t.fee != null && t.fee !== 0) ||
            (t.funding != null && t.funding !== 0),
        );
      const includePatch112 = !strip112 && slice.some((t) => normalizeExternalId(t.externalId) !== null);

      return slice.map((item) => {
        const riskAmount = item.riskAmount != null && item.riskAmount > 0 ? item.riskAmount : null;
        const row: Record<string, unknown> = {
          user_id: user.id,
          account_id: accountId,
          asset: item.asset,
          lot_size: item.lotSize,
          pnl: item.pnl,
          result: item.result,
          setup: item.setup,
          confluences: item.confluences ?? [],
          emotion: item.emotion,
          mistake: item.mistake,
          notes: item.notes ?? '',
          screenshot_path: null,
          risk_amount: riskAmount,
          r_multiple: storedRMultiple(item.pnl, riskAmount),
          risk_is_estimated: false,
          session: item.session ?? 'New York',
          checklist_results: item.checklistResults ?? {},
          date: item.date || now.toISOString(),
        };
        if (includePatch111) {
          row.side = item.side === 'Long' || item.side === 'Short' ? item.side : null;
          row.gross_pnl = item.grossPnl ?? null;
          row.fee = item.fee ?? 0;
          row.funding = item.funding ?? 0;
        }
        if (includePatch112) {
          row.external_id = normalizeExternalId(item.externalId);
        }
        return row;
      });
    };

    const insertRowsWithFallback = async (rows: Record<string, unknown>[]) => {
      let payload = rows;
      let res = await supabase.from('trades').insert(payload).select();
      for (let attempt = 0; attempt < 2 && res.error; attempt++) {
        if (isMissingPatch111ColumnError(res.error)) {
          strip111 = true;
          payload = payload.map(stripPatch111Columns);
        } else if (isMissingPatch112ColumnError(res.error)) {
          strip112 = true;
          payload = payload.map(stripPatch112Columns);
        } else {
          break;
        }
        res = await supabase.from('trades').insert(payload).select();
      }
      return res;
    };

    for (let i = 0; i < allowedItems.length; i += IMPORT_CHUNK_SIZE) {
      const slice = allowedItems.slice(i, i + IMPORT_CHUNK_SIZE);
      const rows = buildChunkRows(slice);
      const { data, error } = await insertRowsWithFallback(rows);

      if (!error) {
        if (Array.isArray(data)) {
          for (const d of data) insertedTrades.push(mapTradeRow(d));
        }
        continue;
      }

      // If a batch hits duplicate (23505) or server Hard Stop (P0001), retry row-by-row so valid rows still land.
      if (isUniqueViolationError(error) || toServerHardStopError(error)) {
        for (const singleItem of slice) {
          const singleRows = buildChunkRows([singleItem]);
          const singleRes = await insertRowsWithFallback(singleRows);
          if (!singleRes.error) {
            if (Array.isArray(singleRes.data)) {
              for (const d of singleRes.data) insertedTrades.push(mapTradeRow(d));
            }
          } else if (isUniqueViolationError(singleRes.error)) {
            skippedDuplicateCount += 1;
          } else if (toServerHardStopError(singleRes.error)) {
            skippedLockedCount += 1;
          } else {
            errorCount += 1;
          }
        }
      } else {
        console.error('Error importing trades batch:', error.code, error.message);
        errorCount += slice.length;
      }
    }

    if (insertedTrades.length > 0) {
      if (get().isLoading) {
        for (const t of insertedTrades) addedDuringLoad.set(t.id, t);
      }
      const insertedIds = new Set(insertedTrades.map((t) => t.id));
      set((state) => {
        const merged = [...insertedTrades, ...state.trades.filter((t) => !insertedIds.has(t.id))];
        merged.sort((a, b) =>
          b.date < a.date ? -1 : b.date > a.date ? 1 : b.id < a.id ? -1 : b.id > a.id ? 1 : 0,
        );
        return { trades: merged };
      });
    }

    return {
      insertedCount: insertedTrades.length,
      skippedDuplicateCount,
      skippedLockedCount,
      errorCount,
    };
  },

  updateTrade: async (id, updates) => {
    const user = useAuthStore.getState().user;
    if (!user) return;

    // Image contract: only a fresh `data:` image triggers an upload; `null` removes the image;
    // anything else (undefined, signed/public URL) leaves the image columns untouched.
    const existingBefore = get().trades.find(t => t.id === id);
    // --- Hard Stop guard (FIRST, before any upload/update) ---
    await guardHardStop('update', existingBefore?.accountId, existingBefore, updates as Record<string, unknown>);
    const previousPath = existingBefore
      ? (existingBefore.screenshotPath ?? null)
      : null;
    let newScreenshotPath: string | null = null;

    if (updates.screenshotFile && typeof updates.screenshotFile === 'string' && updates.screenshotFile.startsWith('data:image')) {
      const compressed = await compressScreenshot(updates.screenshotFile);
      const filename = buildScreenshotPath(user.id, compressed.extension);

      const { data: uploadData, error: uploadError } = await supabase.storage
        .from(SCREENSHOT_BUCKET)
        .upload(filename, compressed.blob, {
          contentType: compressed.contentType,
          upsert: false
        });

      if (uploadError || !uploadData) {
        // P6: fail BEFORE the DB update; state and the old image stay intact.
        console.error('Upload error:', uploadError);
        throw new SaveTradeError('SCREENSHOT_UPLOAD_FAILED');
      }
      newScreenshotPath = filename;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const payload: any = {};
    if (updates.asset !== undefined) payload.asset = updates.asset;
    if (updates.lotSize !== undefined) payload.lot_size = updates.lotSize;
    if (updates.pnl !== undefined) payload.pnl = updates.pnl;
    if (updates.result !== undefined) payload.result = updates.result;
    if (updates.setup !== undefined) payload.setup = updates.setup;
    if (updates.confluences !== undefined) payload.confluences = updates.confluences;
    if (updates.emotion !== undefined) payload.emotion = updates.emotion;
    if (updates.mistake !== undefined) payload.mistake = updates.mistake;
    if (updates.notes !== undefined) payload.notes = updates.notes;
    // P3 risk semantics (S7): presence is detected with `in`, never `!== undefined`.
    const riskPatched = 'riskAmount' in updates;
    const stateRisk: Partial<Pick<Trade, 'riskAmount' | 'rMultiple' | 'riskIsEstimated'>> = {};
    if ('riskIsEstimated' in updates) {
      payload.risk_is_estimated = toRiskIsEstimated(updates.riskIsEstimated);
      stateRisk.riskIsEstimated = payload.risk_is_estimated;
    }
    if (riskPatched || updates.pnl !== undefined) {
      const newRisk = riskPatched
        ? (updates.riskAmount != null && updates.riskAmount > 0 ? updates.riskAmount : null)
        : existingBefore ? existingBefore.riskAmount : null;
      const mergedPnl = updates.pnl !== undefined ? updates.pnl : existingBefore?.pnl;
      if (riskPatched) {
        payload.risk_amount = newRisk;
        stateRisk.riskAmount = newRisk;
        if (!existingBefore || newRisk !== existingBefore.riskAmount) {
          // the user just typed a real value -> no longer estimated
          payload.risk_is_estimated = false;
          stateRisk.riskIsEstimated = false;
        }
      }
      if (mergedPnl !== undefined && (riskPatched || existingBefore)) {
        payload.r_multiple = storedRMultiple(mergedPnl, newRisk);
        stateRisk.rMultiple = payload.r_multiple;
      } else if (riskPatched) {
        // F-7: pnl unknown (trade not in the store) -> never leave a stale r_multiple next to the new risk.
        payload.r_multiple = null;
        stateRisk.rMultiple = null;
      }
    }
    if (updates.session !== undefined) payload.session = updates.session;
    if (updates.date !== undefined) payload.date = updates.date;
    if (updates.checklistResults !== undefined) payload.checklist_results = updates.checklistResults;
    if ('side' in updates) payload.side = updates.side ?? null;
    if ('grossPnl' in updates) payload.gross_pnl = updates.grossPnl ?? null;
    if (updates.fee !== undefined) payload.fee = updates.fee;
    if (updates.funding !== undefined) payload.funding = updates.funding;
    
    const removingImage = updates.screenshotFile === null;
    if (removingImage) {
      payload.screenshot_path = null;
    } else if (newScreenshotPath) {
      payload.screenshot_path = newScreenshotPath;
    }

    // Single update for core columns; fallback strips ONLY patch-111 columns if DB has not applied patch 111 yet.
    let { error } = await supabase
      .from('trades')
      .update(payload)
      .eq('id', id);

    let strippedPatch111 = false;
    if (error && isMissingPatch111ColumnError(error)) {
      const fallbackPayload = stripPatch111Columns(payload);
      if (Object.keys(fallbackPayload).length > 0) {
        console.warn('[trades] patch 111 columns missing in DB; retrying update without side/cost columns.');
        const retry = await supabase
          .from('trades')
          .update(fallbackPayload)
          .eq('id', id);
        error = retry.error;
        strippedPatch111 = !retry.error;
      }
    }

    if (error) {
      console.error('Error updating trade:', error.code, error.message);
      // P6: definitive rejection -> drop the new upload; code-less (ambiguous) error -> queue it.
      if (newScreenshotPath) await rollbackUploadedScreenshot(user.id, newScreenshotPath, error);
      // P5: server Hard Stop rejection -> HardStopError; HARD_STOP_CONFIG_LOCKED passes through.
      const serverStop = toServerHardStopError(error);
      if (serverStop) throw serverStop;
      if (serverHardStopHint(error) === 'HARD_STOP_CONFIG_LOCKED') throw error;
      throw toSaveTradeError(error);
    }

    const imageChanged = Object.prototype.hasOwnProperty.call(payload, 'screenshot_path');
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { screenshotFile: _ignoredFile, riskAmount: _ignoredRisk, riskIsEstimated: _ignoredFlag, ...rawStateUpdates } = updates;
    const stateUpdates = strippedPatch111
      ? Object.fromEntries(
          Object.entries(rawStateUpdates).filter(([k]) => k !== 'side' && k !== 'grossPnl' && k !== 'fee' && k !== 'funding'),
        )
      : rawStateUpdates;

    set(state => ({
      trades: state.trades.map(t => 
        t.id === id 
          ? {
              ...t,
              ...stateUpdates,
              ...stateRisk,
              screenshotPath: imageChanged ? (payload.screenshot_path ?? undefined) : t.screenshotPath
            }
          : t
      )
    }));

    // GC (AFTER the DB update succeeded): drop the replaced/removed file; failures are queued.
    if (imageChanged && previousPath && previousPath !== payload.screenshot_path) {
      await removeScreenshotsOrQueue(user.id, [previousPath]);
    }
  },

  deleteTrade: async (id) => {
    const tradeToDelete = get().trades.find(t => t.id === id);
    // --- Hard Stop guard (FIRST, before the delete and any storage GC) ---
    await guardHardStop('delete', tradeToDelete?.accountId, tradeToDelete, undefined);

    // P6 (KG12): the DB row goes FIRST; the image is touched only after the delete succeeded.
    const { error } = await supabase
      .from('trades')
      .delete()
      .eq('id', id);

    if (error) {
      console.error('Error deleting trade:', error);
      // P5: server Hard Stop rejection -> HardStopError; any other error is rethrown unchanged.
      const serverStop = toServerHardStopError(error);
      if (serverStop) throw serverStop;
      throw error;
    }

    set(state => ({
      trades: state.trades.filter(t => t.id !== id)
    }));

    // Storage GC: remove the screenshot now that the row is gone; failures are queued per user.
    const storagePath = tradeToDelete
      ? (tradeToDelete.screenshotPath ?? null)
      : null;
    if (storagePath) await removeScreenshotsOrQueue(useAuthStore.getState().user?.id, [storagePath]);
  },

  bulkUpdateTrades: async (ids, patch) => {
    const empty: BulkUpdateTradesResult = {
      updatedCount: 0,
      skippedLockedCount: 0,
      errorCount: 0,
    };
    const user = useAuthStore.getState().user;
    const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
    const hasMistake = patch.mistake !== undefined;
    const hasEmotion = patch.emotion !== undefined;
    const hasRisk = 'riskAmount' in patch && patch.riskAmount !== undefined;
    if (!user || uniqueIds.length === 0 || (!hasMistake && !hasEmotion && !hasRisk)) {
      return empty;
    }

    const tradeMap = new Map(get().trades.map(t => [t.id, t]));
    const targets = uniqueIds.map(id => tradeMap.get(id)).filter((t): t is Trade => t !== undefined);
    if (targets.length === 0) return empty;

    const accounts = useAccountStore.getState().accounts;
    const accountById = new Map(accounts.map(a => [a.id, a]));
    const enforcedAccountIds = Array.from(
      new Set(
        targets
          .map(t => t.accountId)
          .filter(accId => {
            const acc = accountById.get(accId);
            return !!acc && effectiveLimit(acc.rules, acc.initialBalance) !== null;
          }),
      ),
    );
    const now = new Date();
    const hardStopTrades = enforcedAccountIds.length > 0 ? await loadHardStopTrades(enforcedAccountIds, now) : null;
    const prefs = hardStopPrefs();

    const normalizedRisk = hasRisk
      ? (patch.riskAmount != null && Number.isFinite(patch.riskAmount) && patch.riskAmount > 0 ? patch.riskAmount : null)
      : undefined;

    let skippedLockedCount = 0;
    const allowedTargets: Trade[] = [];
    for (const trade of targets) {
      const account = accountById.get(trade.accountId);
      if (account && effectiveLimit(account.rules, account.initialBalance) !== null && hardStopTrades !== null) {
        const after: Record<string, unknown> = {};
        if (hasMistake) after.mistake = patch.mistake;
        if (hasEmotion) after.emotion = patch.emotion;
        if (hasRisk) {
          after.riskAmount = normalizedRisk ?? null;
          after.rMultiple = storedRMultiple(trade.pnl, normalizedRisk ?? null);
          after.riskIsEstimated = false;
        }
        const decision = assertMutationAllowed({
          op: 'update',
          accountId: trade.accountId,
          account,
          before: trade,
          after,
          trades: hardStopTrades,
          now,
          ...prefs,
        });
        if (!decision.allowed) {
          skippedLockedCount += 1;
          continue;
        }
      }
      allowedTargets.push(trade);
    }

    let errorCount = 0;
    const updatedStateById = new Map<string, Partial<Trade>>();

    if (allowedTargets.length > 0) {
      if (!hasRisk) {
        const dbPayload: Record<string, unknown> = {};
        if (hasMistake) dbPayload.mistake = patch.mistake;
        if (hasEmotion) dbPayload.emotion = patch.emotion;

        const statePatch: Partial<Trade> = {};
        if (hasMistake) statePatch.mistake = patch.mistake;
        if (hasEmotion) statePatch.emotion = patch.emotion;

        for (let i = 0; i < allowedTargets.length; i += IMPORT_CHUNK_SIZE) {
          const chunk = allowedTargets.slice(i, i + IMPORT_CHUNK_SIZE);
          const chunkIds = chunk.map(t => t.id);
          const { error } = await supabase
            .from('trades')
            .update(dbPayload)
            .in('id', chunkIds);

          if (!error) {
            for (const t of chunk) updatedStateById.set(t.id, statePatch);
            continue;
          }

          if (toServerHardStopError(error)) {
            for (const t of chunk) {
              const rowRes = await supabase
                .from('trades')
                .update(dbPayload)
                .eq('id', t.id);
              if (!rowRes.error) {
                updatedStateById.set(t.id, statePatch);
              } else if (toServerHardStopError(rowRes.error)) {
                skippedLockedCount += 1;
              } else {
                console.error('Error updating trade in bulk:', rowRes.error.code, rowRes.error.message);
                errorCount += 1;
              }
            }
          } else {
            console.error('Error bulk updating trades:', error.code, error.message);
            errorCount += chunk.length;
          }
        }
      } else {
        const nextRisk = normalizedRisk ?? null;
        const CONCURRENCY = 10;
        for (let i = 0; i < allowedTargets.length; i += CONCURRENCY) {
          const slice = allowedTargets.slice(i, i + CONCURRENCY);
          await Promise.all(
            slice.map(async (trade) => {
              const nextR = storedRMultiple(trade.pnl, nextRisk);
              const rowPayload: Record<string, unknown> = {
                risk_amount: nextRisk,
                r_multiple: nextR,
                risk_is_estimated: false,
              };
              if (hasMistake) rowPayload.mistake = patch.mistake;
              if (hasEmotion) rowPayload.emotion = patch.emotion;

              const { error } = await supabase
                .from('trades')
                .update(rowPayload)
                .eq('id', trade.id);

              if (!error) {
                const statePatch: Partial<Trade> = {
                  riskAmount: nextRisk,
                  rMultiple: nextR,
                  riskIsEstimated: false,
                };
                if (hasMistake) statePatch.mistake = patch.mistake;
                if (hasEmotion) statePatch.emotion = patch.emotion;
                updatedStateById.set(trade.id, statePatch);
              } else if (toServerHardStopError(error)) {
                skippedLockedCount += 1;
              } else {
                console.error('Error updating trade risk in bulk:', error.code, error.message);
                errorCount += 1;
              }
            }),
          );
        }
      }
    }

    if (updatedStateById.size > 0) {
      set(state => ({
        trades: state.trades.map(t => {
          const next = updatedStateById.get(t.id);
          return next ? { ...t, ...next } : t;
        }),
      }));
    }

    return {
      updatedCount: updatedStateById.size,
      skippedLockedCount,
      errorCount,
    };
  },

  bulkDeleteTrades: async (ids) => {
    const empty: BulkDeleteTradesResult = {
      deletedCount: 0,
      skippedLockedCount: 0,
      errorCount: 0,
    };
    const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
    if (uniqueIds.length === 0) return empty;

    const tradeMap = new Map(get().trades.map(t => [t.id, t]));
    const targets = uniqueIds.map(id => tradeMap.get(id)).filter((t): t is Trade => t !== undefined);
    if (targets.length === 0) return empty;

    const accounts = useAccountStore.getState().accounts;
    const accountById = new Map(accounts.map(a => [a.id, a]));
    const enforcedAccountIds = Array.from(
      new Set(
        targets
          .map(t => t.accountId)
          .filter(accId => {
            const acc = accountById.get(accId);
            return !!acc && effectiveLimit(acc.rules, acc.initialBalance) !== null;
          }),
      ),
    );
    const now = new Date();
    const hardStopTrades = enforcedAccountIds.length > 0 ? await loadHardStopTrades(enforcedAccountIds, now) : null;
    const prefs = hardStopPrefs();

    let skippedLockedCount = 0;
    const allowedTargets: Trade[] = [];
    for (const trade of targets) {
      const account = accountById.get(trade.accountId);
      if (account && effectiveLimit(account.rules, account.initialBalance) !== null && hardStopTrades !== null) {
        const decision = assertMutationAllowed({
          op: 'delete',
          accountId: trade.accountId,
          account,
          before: trade,
          after: undefined,
          trades: hardStopTrades,
          now,
          ...prefs,
        });
        if (!decision.allowed) {
          skippedLockedCount += 1;
          continue;
        }
      }
      allowedTargets.push(trade);
    }

    if (allowedTargets.length === 0) {
      return { deletedCount: 0, skippedLockedCount, errorCount: 0 };
    }

    let errorCount = 0;
    const deletedIds = new Set<string>();
    const deletedScreenshots: string[] = [];

    for (let i = 0; i < allowedTargets.length; i += IMPORT_CHUNK_SIZE) {
      const chunk = allowedTargets.slice(i, i + IMPORT_CHUNK_SIZE);
      const chunkIds = chunk.map(t => t.id);
      const { error } = await supabase
        .from('trades')
        .delete()
        .in('id', chunkIds);

      if (!error) {
        for (const t of chunk) {
          deletedIds.add(t.id);
          if (t.screenshotPath) deletedScreenshots.push(t.screenshotPath);
        }
        continue;
      }

      if (toServerHardStopError(error)) {
        for (const t of chunk) {
          const rowRes = await supabase
            .from('trades')
            .delete()
            .eq('id', t.id);
          if (!rowRes.error) {
            deletedIds.add(t.id);
            if (t.screenshotPath) deletedScreenshots.push(t.screenshotPath);
          } else if (toServerHardStopError(rowRes.error)) {
            skippedLockedCount += 1;
          } else {
            console.error('Error deleting trade in bulk:', rowRes.error);
            errorCount += 1;
          }
        }
      } else {
        console.error('Error bulk deleting trades:', error);
        errorCount += chunk.length;
      }
    }

    if (deletedIds.size > 0) {
      set(state => ({
        trades: state.trades.filter(t => !deletedIds.has(t.id)),
      }));
      // Storage GC: remove screenshots ONLY AFTER the DB delete succeeded for those rows.
      if (deletedScreenshots.length > 0) {
        await removeScreenshotsOrQueue(useAuthStore.getState().user?.id, deletedScreenshots);
      }
    }

    return {
      deletedCount: deletedIds.size,
      skippedLockedCount,
      errorCount,
    };
  }
}));
