// @vitest-environment jsdom
/** Playbook removal: saved custom setups stay selectable/filterable; edits never overwrite stored checklistResults. */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import { installDomStubs } from "@/test-utils/componentMocks";
import { memoryStorage, createSupabaseMock } from "@/store/__tests__/storeTestHarness";
import type { Trade } from "@/store/useTradeStore";
import type { Account } from "@/store/useAccountStore";

vi.setConfig({ testTimeout: 30_000 });

const mock = vi.hoisted(() => ({
  current: null as null | ReturnType<typeof import("@/store/__tests__/storeTestHarness").createSupabaseMock>,
}));
vi.mock("@/lib/supabase", () => ({
  get supabase() {
    return mock.current!.client;
  },
}));
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("sonner", async () => (await import("@/test-utils/componentMocks")).sonnerMock());
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/i18n/routing", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  Link: ({ children }: { children: React.ReactNode }) => children,
}));

const CUSTOM = "Liquidity Sweep";
const ACC = { id: "acc-1", name: "A", initialBalance: 50_000, rules: {} } as unknown as Account;
const trade = (o: Partial<Trade> = {}): Trade => ({
  id: "t-1", accountId: "acc-1", asset: "MNQ", lotSize: 1, pnl: 50, result: "Win", setup: CUSTOM,
  confluences: [], emotion: "Calm", mistake: "None", notes: "", date: "2020-01-02T10:00:00.000Z",
  riskAmount: 100, rMultiple: 0.5, riskIsEstimated: false, checklistResults: { "old rule": true }, ...o,
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
let updateTrade: ReturnType<typeof vi.fn>;

beforeAll(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  mock.current = createSupabaseMock();
  installDomStubs();
});

beforeEach(async () => {
  localStorage.clear();
  const { useAuthStore } = await import("@/store/useAuthStore");
  const { usePreferenceStore } = await import("@/store/usePreferenceStore");
  const { useAccountStore } = await import("@/store/useAccountStore");
  const { useTradeStore } = await import("@/store/useTradeStore");
  updateTrade = vi.fn(async () => {});
  useAuthStore.setState({ user: { id: "user-1" } as never });
  usePreferenceStore.setState({ preferences: { timezone: "UTC" } as never, prefsLoaded: true, fetchPreferences: vi.fn(async () => {}) } as never);
  useAccountStore.setState({ accounts: [ACC], activeAccountId: "acc-1" });
  useTradeStore.setState({ trades: [trade()], updateTrade } as never);
});

describe("saved custom setups", () => {
  it("Drawer edit preserves the custom setup in the patch and sends no checklistResults", async () => {
    const { TradeSlideOverDrawer } = await import("@/components/TradeSlideOverDrawer");
    const saved = trade();
    render(<TradeSlideOverDrawer isOpen onClose={vi.fn()} onSaved={vi.fn()} tradeToEdit={saved} />);
    await settle();
    fireEvent.submit(document.querySelector("#drawer-trade-form")!);
    await waitFor(() => expect(updateTrade).toHaveBeenCalledTimes(1));
    const patch = updateTrade.mock.calls[0][1] as Record<string, unknown>;
    expect(patch.setup).toBe(CUSTOM);
    expect(patch).not.toHaveProperty("checklistResults");
  });

  it("Drawer edit on a locked day sends no checklistResults", async () => {
    const { useAccountStore } = await import("@/store/useAccountStore");
    const { useTradeStore } = await import("@/store/useTradeStore");
    const locked = trade({ pnl: -150, result: "Loss", date: new Date().toISOString() });
    useAccountStore.setState({ accounts: [{ ...ACC, rules: { maxDailyLoss: 100, maxDailyLossType: "$", enableHardStop: true } } as never] });
    useTradeStore.setState({ trades: [locked] });
    const { TradeSlideOverDrawer } = await import("@/components/TradeSlideOverDrawer");
    render(<TradeSlideOverDrawer isOpen onClose={vi.fn()} onSaved={vi.fn()} tradeToEdit={locked} />);
    await settle();
    expect(screen.getByTestId("hard-stop-edit-restricted")).toBeInTheDocument();
    fireEvent.submit(document.querySelector("#drawer-trade-form")!);
    await waitFor(() => expect(updateTrade).toHaveBeenCalledTimes(1));
    expect(updateTrade.mock.calls[0][1]).not.toHaveProperty("checklistResults");
  });

});
