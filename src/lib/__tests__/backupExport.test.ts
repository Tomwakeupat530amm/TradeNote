import { describe, it, expect, vi } from "vitest";
import {
  BACKUP_APP_NAME,
  BACKUP_PAGE_SIZE,
  BACKUP_SCHEMA_VERSION,
  BackupExportError,
  buildFullBackupPayload,
  fetchAllUserAccountsForBackup,
  fetchAllUserPayoutsForBackup,
  fetchAllUserTradesForBackup,
  formatBackupFilename,
  type BackupQuery,
  type BackupQueryResult,
  type BackupSupabaseClient,
} from "@/lib/backupExport";
import type { Account, AccountRules } from "@/store/useAccountStore";
import type { AccountPayout } from "@/store/usePayoutStore";
import type { Trade } from "@/store/useTradeStore";
import type { UserPreferences } from "@/store/usePreferenceStore";

function createMockSupabase(
  handler: (call: {
    table: string;
    columns: string;
    eqCalls: Array<[string, unknown]>;
    orFilters: string[];
    orders: Array<[string, boolean]>;
    limit?: number;
  }) => BackupQueryResult,
): {
  client: BackupSupabaseClient;
  calls: Array<{
    table: string;
    columns: string;
    eqCalls: Array<[string, unknown]>;
    orFilters: string[];
    orders: Array<[string, boolean]>;
    limit?: number;
  }>;
} {
  const calls: Array<{
    table: string;
    columns: string;
    eqCalls: Array<[string, unknown]>;
    orFilters: string[];
    orders: Array<[string, boolean]>;
    limit?: number;
  }> = [];

  const client: BackupSupabaseClient = {
    from(table: string) {
      return {
        select(columns: string): BackupQuery {
          const rec = {
            table,
            columns,
            eqCalls: [] as Array<[string, unknown]>,
            orFilters: [] as string[],
            orders: [] as Array<[string, boolean]>,
            limit: undefined as number | undefined,
          };

          const execute = () => {
            calls.push({ ...rec, eqCalls: [...rec.eqCalls], orFilters: [...rec.orFilters], orders: [...rec.orders] });
            return Promise.resolve(handler(rec));
          };

          const query: BackupQuery = {
            eq(col, val) {
              rec.eqCalls.push([col, val]);
              return query;
            },
            or(filter) {
              rec.orFilters.push(filter);
              return query;
            },
            order(col, opts) {
              rec.orders.push([col, opts.ascending]);
              return query;
            },
            limit(n) {
              rec.limit = n;
              return execute();
            },
            then(onFulfilled, onRejected) {
              return execute().then(onFulfilled, onRejected);
            },
          };
          return query;
        },
      };
    },
  };

  return { client, calls };
}

function makeRawTradeRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "trade-1",
    user_id: "user-1",
    account_id: "acc-active",
    asset: "BTC-PERP",
    lot_size: 1.5,
    pnl: 250,
    result: "Win",
    setup: "Breakout",
    confluences: ["Trendline"],
    emotion: "Calm",
    mistake: "None",
    notes: "Clean entry",
    screenshot_path: "user-1/1700000000000-aabbccdd.webp",
    date: "2026-12-20T14:00:00.000Z",
    risk_amount: 100,
    r_multiple: 2.5,
    risk_is_estimated: false,
    side: "Long",
    gross_pnl: 260,
    fee: 8,
    funding: -2,
    external_id: "ext-001",
    session: "New York",
    checklist_results: { plan: true },
    ...overrides,
  };
}

// A new AccountRules field fails tsc here until it is listed (then fails the test until sanitizeAccountRules keeps it).
const EVERY_RULE: Record<keyof AccountRules, true> = {
  trailingMaxDrawdown: true, maxPositions: true, maxTradesPerDay: true, quickAssets: true, drawdownMode: true,
  trailingLockMode: true, trailingLockOffset: true, consistencyPercent: true, consistencyResetOnPayout: true,
  profitTarget: true, dailyProfitTarget: true, dailyProfitTargetType: true, maxDailyLoss: true, maxDailyLossType: true,
  dailyLossBasis: true, dailyLossAlertThreshold: true, drawdownAlertThreshold: true, enableHardStop: true,
  defaultRiskType: true, defaultRiskValue: true, riskBase: true, resetTime: true, resetTz: true, archived: true,
  payoutProgram: true, profitSplit: true, brokerMatch: true, scaling: true,
};

describe("backupExport", () => {
  describe("buildFullBackupPayload", () => {
    it("produces schemaVersion 1 payload with counts, multi-account archived data, and zero secrets/emails", () => {
      const accounts: Account[] = [
        {
          id: "acc-active",
          name: "Vest 5K Active",
          type: "Funded",
          initialBalance: 5000,
          purchaseCost: 49,
          rules: { trailingMaxDrawdown: 500, archived: false },
        },
        {
          id: "acc-archived",
          name: "Old Blown 50K",
          type: "Challenge",
          initialBalance: 50000,
          purchaseCost: 150,
          rules: { trailingMaxDrawdown: 2000, archived: true },
        },
      ];
      const payouts: AccountPayout[] = [
        {
          id: "pay-1",
          accountId: "acc-archived",
          amount: 1200,
          date: "2026-11-15T10:00:00.000Z",
          note: "First withdrawal",
        },
      ];
      const trades: Trade[] = [
        {
          id: "t-1",
          accountId: "acc-active",
          asset: "NQ",
          lotSize: 1,
          pnl: 300,
          result: "Win",
          setup: "ORB",
          confluences: ["VWAP"],
          emotion: "Calm",
          mistake: "None",
          notes: "Good trade",
          date: "2026-12-20T15:00:00.000Z",
          riskAmount: 100,
          rMultiple: 3,
          riskIsEstimated: false,
        },
        {
          id: "t-2",
          accountId: "acc-archived",
          asset: "ES",
          lotSize: 2,
          pnl: -150,
          result: "Loss",
          setup: "Fade",
          confluences: [],
          emotion: "FOMO",
          mistake: "Early Entry",
          notes: "",
          date: "2026-11-10T15:00:00.000Z",
          riskAmount: 150,
          rMultiple: -1,
          riskIsEstimated: false,
        },
      ];
      // Intentionally inject sensitive keys to verify sanitization strips them
      const dirtyPrefs = {
        displayName: "Trader Tom",
        timezone: "Asia/Ho_Chi_Minh",
        baseCurrency: "USD",
        psychologyTags: ["Calm"],
        mistakeTags: ["None"],
        confluenceTags: ["VWAP"],
        privacyMode: false,
        theme: "dark",
        email: "secret@example.com",
        access_token: "eyJhbGciOiJIUzI1NiJ9.secret.jwt",
        refresh_token: "refresh-secret",
        apiKey: "sk-live-secret-key-123456",
      } as unknown as UserPreferences;

      const payload = buildFullBackupPayload({
        accounts,
        payouts,
        trades,
        preferences: dirtyPrefs,
        exportedAt: new Date("2026-12-21T08:30:00.000Z"),
      });

      expect(payload.schemaVersion).toBe(BACKUP_SCHEMA_VERSION);
      expect(payload.app).toBe(BACKUP_APP_NAME);
      expect(payload.exportedAt).toBe("2026-12-21T08:30:00.000Z");
      expect(payload.counts).toEqual({ accounts: 2, payouts: 1, trades: 2 });
      expect(payload.accounts.some((a) => a.rules.archived === true)).toBe(true);
      expect(payload.trades.map((t) => t.accountId)).toEqual(["acc-active", "acc-archived"]);

      const serialized = JSON.stringify(payload);
      expect(serialized).not.toContain("secret@example.com");
      expect(serialized).not.toContain("eyJhbGciOiJIUzI1NiJ9");
      expect(serialized).not.toContain("refresh-secret");
      expect(serialized).not.toContain("sk-live-secret-key");
      expect(payload.preferences).toEqual({
        displayName: "Trader Tom",
        timezone: "Asia/Ho_Chi_Minh",
        baseCurrency: "USD",
        psychologyTags: ["Calm"],
        mistakeTags: ["None"],
        confluenceTags: ["VWAP"],
        privacyMode: false,
        theme: "dark",
      });
    });
  });

  describe("fetchAllUserTradesForBackup", () => {
    it("keeps every account rule", () => {
      // The values are placeholders: only key presence is checked.
      const rules = { ...EVERY_RULE, quickAssets: ["MNQ"], brokerMatch: {}, scaling: [] } as unknown as AccountRules;
      const payload = buildFullBackupPayload({
        accounts: [{ id: "a", name: "A", type: "Funded", initialBalance: 50000, rules }],
        payouts: [],
        trades: [],
        preferences: null,
        exportedAt: new Date("2026-12-22T00:00:00.000Z"),
      });
      expect(Object.keys(payload.accounts[0].rules).sort()).toEqual(Object.keys(EVERY_RULE).sort());
    });

    it("keeps the broker match of an account", () => {
      const brokerMatch = { at: "2026-12-22T00:00:00.000Z", balance: 50200, threshold: 49000 };
      const payload = buildFullBackupPayload({
        accounts: [{ id: "a", name: "A", type: "Funded", initialBalance: 50000, rules: { trailingMaxDrawdown: 2500, brokerMatch } }],
        payouts: [],
        trades: [],
        preferences: null,
        exportedAt: new Date("2026-12-22T00:00:00.000Z"),
      });
      expect(payload.accounts[0].rules.brokerMatch).toEqual(brokerMatch);
    });

    it("keyset pages across all accounts (active + archived) and stops only on an empty page", async () => {
      const pages: Record<string, unknown>[][] = [
        // Short page (< 500) to prove we do NOT stop early when server caps max_rows below PAGE_SIZE
        [
          makeRawTradeRow({ id: "t-3", account_id: "acc-active", date: "2026-12-20T14:00:00.000Z" }),
          makeRawTradeRow({ id: "t-2", account_id: "acc-archived", date: "2026-12-19T14:00:00.000Z" }),
        ],
        [
          makeRawTradeRow({ id: "t-1", account_id: "acc-archived", date: "2026-12-19T14:00:00.000Z" }),
        ],
        [],
      ];
      let pageIndex = 0;

      const { client, calls } = createMockSupabase(() => {
        const rows = pages[pageIndex++] ?? [];
        return { data: rows, error: null };
      });

      const trades = await fetchAllUserTradesForBackup(client, "user-1");

      expect(trades).toHaveLength(3);
      expect(trades.map((t) => t.id)).toEqual(["t-3", "t-2", "t-1"]);
      expect(trades.map((t) => t.accountId)).toEqual(["acc-active", "acc-archived", "acc-archived"]);
      expect(calls).toHaveLength(3);
      for (const call of calls) {
        expect(call.table).toBe("trades");
        expect(call.eqCalls).toEqual([["user_id", "user-1"]]);
        expect(call.orders).toEqual([
          ["date", false],
          ["id", false],
        ]);
        expect(call.limit).toBe(BACKUP_PAGE_SIZE);
      }
      expect(calls[0].orFilters).toEqual([]);
      expect(calls[1].orFilters).toEqual([
        'date.lt."2026-12-19T14:00:00.000Z",and(date.eq."2026-12-19T14:00:00.000Z",id.lt.t-2)',
      ]);
      expect(calls[2].orFilters).toEqual([
        'date.lt."2026-12-19T14:00:00.000Z",and(date.eq."2026-12-19T14:00:00.000Z",id.lt.t-1)',
      ]);
    });

    it("throws BackupExportError on DB error mid-pagination (never returns partial trades)", async () => {
      let page = 0;
      const { client } = createMockSupabase(() => {
        page += 1;
        if (page === 1) {
          return { data: [makeRawTradeRow({ id: "t-1" })], error: null };
        }
        return { data: null, error: { code: "57014", message: "statement timeout" } };
      });

      await expect(fetchAllUserTradesForBackup(client, "user-1")).rejects.toThrow(BackupExportError);
      page = 0;
      await expect(fetchAllUserTradesForBackup(client, "user-1")).rejects.toMatchObject({
        code: "57014",
      });
    });

    it("throws BackupExportError with code STALLED if keyset cursor does not advance", async () => {
      const repeatingRow = makeRawTradeRow({ id: "t-stuck", date: "2026-12-20T14:00:00.000Z" });
      const { client } = createMockSupabase(() => ({ data: [repeatingRow], error: null }));

      await expect(fetchAllUserTradesForBackup(client, "user-1")).rejects.toMatchObject({
        name: "BackupExportError",
        code: "STALLED",
      });
    });

    it("throws BackupExportError when userId is empty", async () => {
      const { client } = createMockSupabase(() => ({ data: [], error: null }));
      await expect(fetchAllUserTradesForBackup(client, "   ")).rejects.toMatchObject({
        code: "INVALID_USER",
      });
    });
  });

  describe("fetchAllUserAccountsForBackup & fetchAllUserPayoutsForBackup", () => {
    it("loads active and archived accounts and throws on DB failure", async () => {
      const { client } = createMockSupabase(() => ({
        data: [
          { id: "a1", name: "Active", type: "Funded", initial_balance: 5000, purchase_cost: 49, rules: { trailingMaxDrawdown: 500 } },
          { id: "a2", name: "Archived", type: "Challenge", initial_balance: 50000, purchase_cost: 99, rules: { trailingMaxDrawdown: 2000, archived: true } },
        ],
        error: null,
      }));

      const accounts = await fetchAllUserAccountsForBackup(client, "user-1");
      expect(accounts).toHaveLength(2);
      expect(accounts[1].rules.archived).toBe(true);

      const failing = createMockSupabase(() => ({ data: null, error: { code: "42501", message: "denied" } }));
      await expect(fetchAllUserAccountsForBackup(failing.client, "user-1")).rejects.toThrow(BackupExportError);
    });

    it("returns empty payouts when table is missing (pre-110), and throws on real DB errors", async () => {
      const missingTable = createMockSupabase(() => ({
        data: null,
        error: { code: "42P01", message: 'relation "public.account_payouts" does not exist' },
      }));
      await expect(fetchAllUserPayoutsForBackup(missingTable.client, "user-1")).resolves.toEqual([]);

      const realError = createMockSupabase(() => ({
        data: null,
        error: { code: "500", message: "connection lost" },
      }));
      await expect(fetchAllUserPayoutsForBackup(realError.client, "user-1")).rejects.toThrow(BackupExportError);
    });
  });

  describe("formatBackupFilename", () => {
    it("formats date as tradenote-backup-YYYY-MM-DD.json", () => {
      expect(formatBackupFilename(new Date("2026-12-21T22:45:00.000Z"))).toBe("tradenote-backup-2026-12-21.json");
      expect(formatBackupFilename(new Date("2026-01-05T00:00:00.000Z"))).toBe("tradenote-backup-2026-01-05.json");
      const spy = vi.spyOn(Date, "now");
      expect(formatBackupFilename(new Date("invalid"))).toMatch(/^tradenote-backup-\d{4}-\d{2}-\d{2}\.json$/);
      spy.mockRestore();
    });
  });
});
