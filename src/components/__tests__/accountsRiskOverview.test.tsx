// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { installDomStubs } from "@/test-utils/componentMocks";
import { memoryStorage } from "@/store/__tests__/storeTestHarness";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { useAccountStore, type Account } from "@/store/useAccountStore";
import { useTradeStore, type Trade } from "@/store/useTradeStore";
import { usePayoutStore } from "@/store/usePayoutStore";
import { useAuthStore } from "@/store/useAuthStore";
import { AccountsRiskOverview } from "@/components/AccountsRiskOverview";
import { fetchRiskTrades } from "@/hooks/useAccountsRisk";

const db = vi.hoisted(() => ({
  rows: [] as { id: string; account_id: string; pnl: number; date: string }[],
  error: null as { code: string } | null,
  maxRows: 1000,
  calls: [] as string[],
}));

// Keyset server: rows are already `date desc, id desc`; the cursor id is the last row served.
vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      getSession: async () => ({ data: { session: null }, error: null }),
    },
    from:(table: string) => {
      db.calls.push(table);
      let after: string | null = null;
      const chain = {
        select: () => chain,
        in: () => chain,
        eq: () => chain,
        or: (f: string) => {
          after = /id\.lt\.([^)]+)\)/.exec(f)![1];
          return chain;
        },
        order: () => chain,
        limit: async (n: number) => {
          const from = after ? db.rows.findIndex((r) => r.id === after) + 1 : 0;
          return { data: db.error ? null : db.rows.slice(from, from + Math.min(n, db.maxRows)), error: db.error };
        },
        // the payouts query is awaited without .limit()
        then: (resolve: (v: unknown) => void) => resolve({ data: [], error: null }),
      };
      return chain;
    },
  },
}));
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());

const acc = (id: string, maxDailyLoss = 500): Account => ({
  id,
  name: id,
  type: "Apex",
  initialBalance: 50_000,
  rules: { trailingMaxDrawdown: 2000, maxDailyLoss },
});
const row = (id: string, account_id: string, pnl: number) => ({ id, account_id, pnl, date: new Date().toISOString() });
const text = () => document.body.textContent ?? "";

beforeAll(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  installDomStubs();
});
beforeEach(() => {
  db.rows = [row("1", "a", -100), row("2", "b", -500)];
  db.error = null;
  db.maxRows = 1000;
  db.calls = [];
  useAuthStore.setState({ user: { id: "u1" } as never });
  usePreferenceStore.setState({ preferences: { timezone: "UTC" } as never, prefsLoaded: true });
  useAccountStore.setState({ accounts: [acc("a"), acc("b")], activeAccountId: "a" });
  useTradeStore.setState({ trades: [], isFullyLoaded: false, loadedAccountId: null, isLoading: false, loadError: null });
  usePayoutStore.setState({ payouts: [], allPayoutsLoaded: false, lastError: null, schemaUnavailable: false });
});

describe("AccountsRiskOverview", () => {
  it("renders nothing and fetches nothing with one eligible account", () => {
    useAccountStore.setState({ accounts: [acc("a")] });
    const { container } = render(<AccountsRiskOverview />);
    expect(container.innerHTML).toBe("");
    expect(db.calls).toEqual([]);
  });

  it("lists the most dangerous first, marks the active row and switches on tap", async () => {
    render(<AccountsRiskOverview />);
    const buttons = await screen.findAllByRole("button");
    expect(buttons.map((b) => b.dataset.testid)).toEqual(["account-risk-b", "account-risk-a"]);
    expect(buttons[0].textContent).toContain("AccountsRisk.limit_reached");
    expect(buttons[1]).toHaveAttribute("aria-current", "true");
    fireEvent.click(buttons[0]);
    expect(useAccountStore.getState().activeAccountId).toBe("b");
  });

  it("uses the store's trades for the loaded active account", async () => {
    render(<AccountsRiskOverview />);
    await screen.findByTestId("account-risk-a");
    const logged = { id: "new", accountId: "a", pnl: -250, date: new Date().toISOString() } as Trade;
    act(() => useTradeStore.setState({ trades: [logged], isFullyLoaded: true, loadedAccountId: "a" }));
    expect(screen.getByTestId("account-risk-a").textContent).toContain("$250");
  });

  it("masks money in Privacy Mode", async () => {
    usePreferenceStore.setState({ preferences: { timezone: "UTC", privacyMode: true } as never });
    render(<AccountsRiskOverview />);
    await screen.findByTestId("account-risk-a");
    expect(text()).not.toContain("$");
    expect(text()).toContain("••••");
  });

  it("shows one error line and no numbers, then recovers on retry", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    db.error = { code: "500" };
    render(<AccountsRiskOverview />);
    await screen.findByRole("alert");
    expect(text()).not.toContain("$");
    expect(screen.queryByTestId("account-risk-a")).toBeNull();
    db.error = null;
    fireEvent.click(screen.getByText("AccountsRisk.retry"));
    await waitFor(() => expect(screen.getByTestId("account-risk-a")).toBeInTheDocument());
  });

  it("pages past the 1000-row server limit", async () => {
    db.rows = Array.from({ length: 1200 }, (_, i) => row(String(i), "a", 1));
    db.maxRows = 300;
    expect(await fetchRiskTrades(["a", "b"])).toHaveLength(1200);
  });
});
