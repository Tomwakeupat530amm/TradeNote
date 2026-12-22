// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@/test-utils/componentMocks";

vi.setConfig({ testTimeout: 30_000 });

const hoisted = vi.hoisted(() => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
  }),
  queryResponder: vi.fn(),
}));

vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("sonner", () => ({ toast: hoisted.toast, Toaster: () => null }));
vi.mock("@/i18n/routing", () => ({
  Link: ({ href, ...props }: { href: string }) => <a href={href} {...props} />,
}));
vi.mock("@/components/OrphanCleanupCard", () => ({
  default: () => <div data-testid="orphan-cleanup-stub" />,
}));
vi.mock("@/components/TimezoneSuggestionBanner", () => ({
  default: () => null,
}));

vi.mock("@/lib/supabase", () => {
  const from = (table: string) => ({
    select: (columns: string) => {
      const state = {
        table,
        columns,
        eqCalls: [] as Array<[string, unknown]>,
        orFilters: [] as string[],
        orders: [] as Array<[string, boolean]>,
        limit: undefined as number | undefined,
      };
      const exec = () => Promise.resolve(hoisted.queryResponder({ ...state }));
      const chain: Record<string, unknown> = {
        eq(col: string, val: unknown) {
          state.eqCalls.push([col, val]);
          return chain;
        },
        or(filter: string) {
          state.orFilters.push(filter);
          return chain;
        },
        order(col: string, opts: { ascending: boolean }) {
          state.orders.push([col, opts.ascending]);
          return chain;
        },
        limit(n: number) {
          state.limit = n;
          return exec();
        },
        single() {
          return exec();
        },
        then(onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
          return exec().then(onFulfilled, onRejected);
        },
      };
      return chain;
    },
  });

  return {
    supabase: {
      from,
      auth: {
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
        getSession: async () => ({ data: { session: null }, error: null }),
        refreshSession: async () => ({ data: { session: null }, error: null }),
        updateUser: async () => ({ error: null }),
      },
      storage: {
        from: () => ({
          upload: async () => ({ data: null, error: null }),
          getPublicUrl: () => ({ data: { publicUrl: "" } }),
        }),
      },
    },
  };
});

async function renderSettings() {
  const { useAuthStore } = await import("@/store/useAuthStore");
  const { useAccountStore } = await import("@/store/useAccountStore");
  const { usePreferenceStore } = await import("@/store/usePreferenceStore");

  useAuthStore.setState({
    user: { id: "user-backup-1", email: "private-trader@example.com" } as never,
    isLoading: false,
  });
  useAccountStore.setState({
    accounts: [
      {
        id: "acc-1",
        name: "Active 5K",
        type: "Funded",
        initialBalance: 5000,
        purchaseCost: 49,
        rules: { trailingMaxDrawdown: 500 },
      },
    ],
    activeAccountId: "acc-1",
    isLoading: false,
  });
  usePreferenceStore.setState({
    preferences: {
      displayName: "Trader",
      timezone: "Asia/Ho_Chi_Minh",
      baseCurrency: "USD",
      psychologyTags: ["Calm"],
      mistakeTags: ["None"],
      confluenceTags: ["Order Block"],
      privacyMode: false,
      theme: "dark",
    },
    isLoading: false,
    prefsLoaded: true,
    fetchPreferences: vi.fn().mockResolvedValue(undefined),
  });

  const { default: SettingsPage } = await import("@/app/[locale]/settings/page");
  return render(<SettingsPage />);
}

describe("Settings Full JSON Backup card", () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  let createObjectURLSpy: ReturnType<typeof vi.fn>;
  let revokeObjectURLSpy: ReturnType<typeof vi.fn>;
  let anchorClickSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    createObjectURLSpy = vi.fn(() => "blob:backup-url");
    revokeObjectURLSpy = vi.fn();
    URL.createObjectURL = createObjectURLSpy as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = revokeObjectURLSpy as unknown as typeof URL.revokeObjectURL;
    anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  });

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    anchorClickSpy.mockRestore();
  });

  it("renders the Full Backup card and exports all accounts (incl. archived), trades, payouts, and preferences", async () => {
    let tradeCalls = 0;
    let payoutCalls = 0;

    hoisted.queryResponder.mockImplementation((req: { table: string }) => {
      if (req.table === "accounts") {
        return {
          data: [
            { id: "acc-1", name: "Active 5K", type: "Funded", initial_balance: 5000, purchase_cost: 49, rules: { trailingMaxDrawdown: 500 } },
            { id: "acc-2", name: "Archived 50K", type: "Challenge", initial_balance: 50000, purchase_cost: 150, rules: { trailingMaxDrawdown: 2000, archived: true } },
          ],
          error: null,
        };
      }
      if (req.table === "account_payouts") {
        payoutCalls += 1;
        if (payoutCalls === 1) {
          return {
            data: [{ id: "pay-1", account_id: "acc-2", amount: 900, date: "2026-12-01T00:00:00.000Z", note: "Payout 1" }],
            error: null,
          };
        }
        return { data: [], error: null };
      }
      if (req.table === "trades") {
        tradeCalls += 1;
        if (tradeCalls === 1) {
          return {
            data: [
              { id: "tr-1", account_id: "acc-1", asset: "BTC-PERP", lot_size: 1, pnl: 200, result: "Win", setup: "ORB", confluences: [], emotion: "Calm", mistake: "None", notes: "", date: "2026-12-20T12:00:00.000Z", risk_amount: 100, r_multiple: 2, risk_is_estimated: false },
              { id: "tr-2", account_id: "acc-2", asset: "NQ", lot_size: 1, pnl: -100, result: "Loss", setup: "Fade", confluences: [], emotion: "FOMO", mistake: "Early Entry", notes: "", date: "2026-11-12T12:00:00.000Z", risk_amount: 100, r_multiple: -1, risk_is_estimated: false },
            ],
            error: null,
          };
        }
        return { data: [], error: null };
      }
      return { data: [], error: null };
    });

    await renderSettings();

    expect(screen.getByTestId("full-backup-card")).toBeInTheDocument();
    const btn = screen.getByTestId("export-full-backup-btn");
    expect(btn).toBeEnabled();

    fireEvent.click(btn);

    await waitFor(() => expect(hoisted.toast.success).toHaveBeenCalledTimes(1));
    expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLSpy).toHaveBeenCalledWith("blob:backup-url");

    // Inspect the actual downloaded Blob content
    const blobArg = createObjectURLSpy.mock.calls[0][0] as Blob;
    const rawText = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsText(blobArg);
    });
    const parsed = JSON.parse(rawText);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.app).toBe("TradeNote");
    expect(parsed.counts).toEqual({ accounts: 2, payouts: 1, trades: 2 });
    expect(parsed.accounts.map((a: { id: string }) => a.id)).toEqual(["acc-1", "acc-2"]);
    expect(parsed.trades.map((t: { accountId: string }) => t.accountId)).toEqual(["acc-1", "acc-2"]);
    expect(rawText).not.toContain("private-trader@example.com");

    expect(hoisted.toast.success).toHaveBeenCalledWith("Settings.backup_success");
    expect(hoisted.toast.error).not.toHaveBeenCalled();
  });

  it("shows error toast and does NOT trigger a partial download when a fetch fails", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    hoisted.queryResponder.mockImplementation((req: { table: string }) => {
      if (req.table === "trades") {
        return { data: null, error: { code: "57014", message: "query timeout" } };
      }
      return { data: [], error: null };
    });

    await renderSettings();

    fireEvent.click(screen.getByTestId("export-full-backup-btn"));

    await waitFor(() => expect(hoisted.toast.error).toHaveBeenCalledTimes(1));
    expect(hoisted.toast.error).toHaveBeenCalledWith("Settings.backup_failed");
    expect(hoisted.toast.success).not.toHaveBeenCalled();
    expect(createObjectURLSpy).not.toHaveBeenCalled();
    expect(anchorClickSpy).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });
});
