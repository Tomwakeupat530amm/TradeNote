import { create } from 'zustand';
import { supabase } from '@/lib/supabase';
import { useAuthStore } from './useAuthStore';
import { usePreferenceStore } from './usePreferenceStore';
import { evaluateAccountConfigChange, HardStopError, isAccountConfigChangeRelevant } from '@/lib/hardStop';
import { toServerConfigLockedError } from '@/lib/hardStopServerError';
import { defaultQueueStore, enqueueOrphanPaths, removeOrQueueStorageObjects } from '@/lib/orphanScreenshots';
import { SCREENSHOT_BUCKET } from '@/lib/screenshotStorage';

/** L2a: keyset page size for collecting an account's screenshot paths (PROD max_rows = 1000). */
const ACCOUNT_PATH_PAGE = 500;
const ACCOUNT_PATH_MAX_PAGES = 10_000;

/**
 * L2a: every screenshot_path of the account's trades, keyset paged by date desc, id desc until an
 * EMPTY page (a short page is not the end when the server caps rows). Any query error or a stalled
 * cursor throws, so deleteAccount stops before deleting anything.
 */
async function collectAccountScreenshotPaths(accountId: string): Promise<string[]> {
  const paths: string[] = [];
  let cursor: { date: string; id: string } | null = null;
  for (let page = 0; page < ACCOUNT_PATH_MAX_PAGES; page++) {
    let q = supabase.from('trades').select('id, date, screenshot_path').eq('account_id', accountId);
    if (cursor) q = q.or(`date.lt."${cursor.date}",and(date.eq."${cursor.date}",id.lt.${cursor.id})`);
    const { data, error } = await q.order('date', { ascending: false }).order('id', { ascending: false }).limit(ACCOUNT_PATH_PAGE);
    if (error || !data) throw new Error(`Could not collect account screenshots: ${error?.message ?? 'no data'}`);
    if (data.length === 0) return paths;
    for (const r of data as { id: unknown; date: unknown; screenshot_path: unknown }[]) {
      if (typeof r.screenshot_path === 'string' && r.screenshot_path) paths.push(r.screenshot_path);
    }
    const last = data[data.length - 1] as { id: unknown; date: unknown };
    const next = { date: String(last.date), id: String(last.id) };
    if (cursor && cursor.date === next.date && cursor.id === next.id) throw new Error('Could not collect account screenshots: cursor stalled');
    cursor = next;
  }
  throw new Error('Could not collect account screenshots: paging did not terminate');
}

export type DrawdownMode = "Static" | "Intraday" | "End of Day";
export type TrailingLockMode = "none" | "starting_balance" | "starting_balance_plus";
export type DailyLossBasis = "initial_balance" | "sod_balance";

/** One step of a contract scaling plan: up to `upTo` profit (null = no ceiling), `max` minis. */
export interface ScalingTier {
  upTo: number | null;
  max: number;
}

export type PayoutProgram = "bulenox_master" | "bulenox_momentum" | "bulenox_fast_track" | "vest_funded";

/** Numbers copied from the broker platform at `at`; applied by propRisk. */
export interface BrokerMatch {
  at: string;
  balance?: number;
  threshold?: number;
}

export interface AccountRules {
  brokerMatch?: BrokerMatch;
  /** Funded accounts: which official payout rules apply (dashboard payout card). */
  payoutProgram?: PayoutProgram;
  /** Vest only: trader's share of a payout, percent. */
  profitSplit?: number;
  scaling?: ScalingTier[];
  maxPositions?: number;
  /** Optional soft daily trade-count cap (warns prominently when reached, does not block saves). */
  maxTradesPerDay?: number;
  /** Account-specific quick-pick asset tickers shown in Quick Log and Detailed Drawer. */
  quickAssets?: string[];
  drawdownMode?: DrawdownMode;
  trailingMaxDrawdown: number;
  trailingLockMode?: TrailingLockMode;
  /** Dollar offset above initialBalance when trailingLockMode === "starting_balance_plus" (defaults to 100). */
  trailingLockOffset?: number;
  consistencyPercent?: number;
  consistencyResetOnPayout?: boolean;
  profitTarget?: number;
  maxDailyLoss?: number;
  maxDailyLossType?: "%" | "$";
  dailyProfitTarget?: number;
  dailyProfitTargetType?: "%" | "$";
  dailyLossBasis?: DailyLossBasis;
  dailyLossAlertThreshold?: number; // e.g. 80 (%)
  drawdownAlertThreshold?: number; // e.g. 80 (%)
  enableHardStop?: boolean;
  defaultRiskType?: "%" | "$";
  defaultRiskValue?: number;
  riskBase?: "drawdown" | "balance";
  /** Per-account trading-day reset "HH:mm" (blank = 00:00 in the user's timezone). */
  resetTime?: string;
  /** Per-account reset IANA timezone (blank = the user's timezone). */
  resetTz?: string;
  /** Zero-DB archive flag: hides closed/blown accounts from active switcher while preserving cashflow history. */
  archived?: boolean;
}

export interface Account {
  id: string;
  name: string;
  type: string;
  initialBalance: number;
  /** Optional prop-firm purchase/reset cost in USD (>= 0, patch 113). Defaults to 0. */
  purchaseCost?: number;
  rules: AccountRules;
}

export type TradingAccount = Account;

export function isAccountArchived(account: { rules?: AccountRules | null } | null | undefined): boolean {
  return account?.rules?.archived === true;
}

export function getActiveAccounts<T extends { rules?: AccountRules | null }>(accounts: readonly T[]): T[] {
  return accounts.filter((a) => !isAccountArchived(a));
}

export function resolvePreferredActiveAccountId(
  accounts: readonly Account[],
  savedActiveId: string | null | undefined,
): string | null {
  if (accounts.length === 0) return null;
  const activeAccounts = getActiveAccounts(accounts);
  if (savedActiveId) {
    const saved = accounts.find((a) => a.id === savedActiveId);
    if (saved) {
      if (!isAccountArchived(saved)) return saved.id;
      return activeAccounts[0]?.id ?? saved.id;
    }
  }
  return activeAccounts[0]?.id ?? accounts[0].id;
}

const PATCH_113_COL_RE = /\bpurchase_cost\b/i;

function normalizePurchaseCost(value: unknown): number {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Number(n.toFixed(2));
}

/** True ONLY when DB rejects an insert/update because patch 113 (`purchase_cost`) is not installed yet. */
function isMissingPatch113ColumnError(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code ?? '');
  if (code !== 'PGRST204' && code !== '42703') return false;
  return PATCH_113_COL_RE.test(String(error.message ?? ''));
}

interface AccountState {
  accounts: Account[];
  activeAccountId: string | null;
  isLoading: boolean;
  setActiveAccount: (id: string) => void;
  fetchAccounts: () => Promise<void>;
  addAccount: (account: Omit<Account, 'id'>) => Promise<Account | null>;
  updateAccount: (id: string, updates: Partial<Account>) => Promise<void>;
  deleteAccount: (id: string) => Promise<void>;
}

export const useAccountStore = create<AccountState>((set, get) => ({
  accounts: [],
  activeAccountId: null,
  isLoading: false,

  setActiveAccount: (id) => {
    set({ activeAccountId: id });
    if (typeof window !== 'undefined') {
      localStorage.setItem('tradeNoteActiveAccount', id);
    }
  },

  fetchAccounts: async () => {
    const user = useAuthStore.getState().user;
    if (!user) return;

    set({ isLoading: true });
    const { data, error } = await supabase
      .from('accounts')
      .select('*')
      .order('created_at', { ascending: true });

    if (error) {
      console.error('Error fetching accounts:', error);
    } else if (data) {
      const formattedAccounts: Account[] = data.map(d => ({
        id: d.id,
        name: d.name,
        type: d.type,
        initialBalance: d.initial_balance,
        purchaseCost: normalizePurchaseCost(d.purchase_cost),
        rules: d.rules && typeof d.rules === "object" ? d.rules : { trailingMaxDrawdown: 0 },
      }));
      
      set({ accounts: formattedAccounts });

      // Restore active account from local storage if valid & non-archived; otherwise prefer first non-archived account.
      const savedActive =
        typeof window !== 'undefined'
          ? localStorage.getItem('tradeNoteActiveAccount')
          : get().activeAccountId;
      const nextActiveId = resolvePreferredActiveAccountId(formattedAccounts, savedActive);
      set({ activeAccountId: nextActiveId });
      if (typeof window !== 'undefined') {
        if (nextActiveId) {
          localStorage.setItem('tradeNoteActiveAccount', nextActiveId);
        } else {
          localStorage.removeItem('tradeNoteActiveAccount');
        }
      }
    }
    set({ isLoading: false });
  },

  addAccount: async (account) => {
    const user = useAuthStore.getState().user;
    if (!user) return null;

    const baseRow = {
      user_id: user.id,
      name: account.name,
      type: account.type,
      initial_balance: account.initialBalance,
      rules: account.rules,
    };

    let { data, error } = await supabase
      .from('accounts')
      .insert([{
        ...baseRow,
        purchase_cost: normalizePurchaseCost(account.purchaseCost),
      }])
      .select()
      .single();

    if (error && isMissingPatch113ColumnError(error)) {
      console.warn('[useAccountStore] public.accounts.purchase_cost unavailable (apply patch 113); retrying insert without purchase_cost.');
      ({ data, error } = await supabase
        .from('accounts')
        .insert([baseRow])
        .select()
        .single());
    }

    if (error) {
      console.error('Error adding account:', error);
      throw error;
    }

    if (data) {
      const newAccount: Account = {
        id: data.id,
        name: data.name,
        type: data.type,
        initialBalance: data.initial_balance,
        purchaseCost: normalizePurchaseCost(data.purchase_cost),
        rules: data.rules,
      };
      
      const currentAccounts = get().accounts;
      set({ accounts: [...currentAccounts, newAccount] });
      get().setActiveAccount(newAccount.id);
      return newAccount;
    }
    return null;
  },

  updateAccount: async (id, updates) => {
    // D6 config-lock guard (client), BEFORE any write. Fast path: no D6 field changed -> no fetch (E-19).
    const oldAccount = get().accounts.find(a => a.id === id);
    if (oldAccount && isAccountConfigChangeRelevant(oldAccount, updates)) {
      // Lazy import: useTradeStore imports this store (no static cycle).
      const { loadHardStopTrades } = await import('./useTradeStore');
      const trades = await loadHardStopTrades([id]);
      if (trades) {
        const { preferences, prefsLoaded } = usePreferenceStore.getState();
        const decision = evaluateAccountConfigChange({
          oldAccount,
          updates,
          trades,
          tz: preferences?.timezone ?? null,
          prefsLoaded,
        });
        if (!decision.allowed) throw new HardStopError('HARD_STOP_CONFIG_LOCKED');
      }
    }

    const basePayload: Record<string, unknown> = {
      name: updates.name,
      type: updates.type,
      initial_balance: updates.initialBalance,
      rules: updates.rules,
    };
    const updatePayload: Record<string, unknown> =
      updates.purchaseCost !== undefined
        ? { ...basePayload, purchase_cost: normalizePurchaseCost(updates.purchaseCost) }
        : basePayload;

    let { error } = await supabase
      .from('accounts')
      .update(updatePayload)
      .eq('id', id);

    let persistedPurchaseCost = updates.purchaseCost !== undefined ? normalizePurchaseCost(updates.purchaseCost) : undefined;
    if (error && isMissingPatch113ColumnError(error)) {
      console.warn('[useAccountStore] public.accounts.purchase_cost unavailable (apply patch 113); retrying update without purchase_cost.');
      persistedPurchaseCost = undefined;
      ({ error } = await supabase
        .from('accounts')
        .update(basePayload)
        .eq('id', id));
    }

    if (error) {
      console.error('Error updating account:', error);
      // P7 (KG10): server config-lock (P0001 + HINT HARD_STOP_CONFIG_LOCKED, trigger 053) -> HardStopError
      // so accounts/page.tsx shows the localized HardStop message; never swallowed. State is untouched (no optimistic write).
      const configLocked = toServerConfigLockedError(error);
      if (configLocked) throw configLocked;
      throw error;
    }

    const normalizedUpdates: Partial<Account> =
      persistedPurchaseCost !== undefined
        ? { ...updates, purchaseCost: persistedPurchaseCost }
        : (() => {
            const rest = { ...updates };
            delete rest.purchaseCost;
            return rest;
          })();

    const currentAccounts = get().accounts;
    const newAccounts = currentAccounts.map(a => 
      a.id === id ? { ...a, ...normalizedUpdates } : a
    );
    set({ accounts: newAccounts });
  },
  
  deleteAccount: async (id) => {
    // L2a: collect the account's screenshot paths FIRST; a failure throws before anything is deleted.
    const paths = await collectAccountScreenshotPaths(id);
    const userId = useAuthStore.getState().user?.id;
    const owned = userId ? paths.filter((p) => p.startsWith(`${userId}/`)) : []; // L2a: only {user.id}/ paths

    const { error } = await supabase.from('accounts').delete().eq('id', id); // L2a: DB delete first

    if (error) {
      console.error('Error deleting account:', error);
      // A coded error is a definitive rejection: storage is never touched. A code-less error
      // (network/timeout) is ambiguous - the delete may have committed - so the paths are queued;
      // retryOrphanQueue re-checks "not referenced" before removing anything.
      const coded = typeof error.code === 'string' && error.code.trim() !== '';
      if (!coded && userId) enqueueOrphanPaths(defaultQueueStore(), userId, owned); // L2a: code-less error is queued, never removed
      throw error;
    }

    // DB delete succeeded: remove the images now; failures are queued, never thrown.
    const { failedPaths } = await removeOrQueueStorageObjects(supabase.storage.from(SCREENSHOT_BUCKET), defaultQueueStore(), userId, owned);
    if (failedPaths.length > 0) console.warn('Could not remove account screenshot(s) from storage; queued for cleanup:', failedPaths.length);

    const currentAccounts = get().accounts;
    const newAccounts = currentAccounts.filter(a => a.id !== id);
    set({ accounts: newAccounts });
    
    if (get().activeAccountId === id) {
      const nextActiveId = resolvePreferredActiveAccountId(newAccounts, null);
      if (nextActiveId) {
        get().setActiveAccount(nextActiveId);
      } else {
        set({ activeAccountId: null });
        if (typeof window !== 'undefined') {
          localStorage.removeItem('tradeNoteActiveAccount');
        }
      }
    }
  }
}));
