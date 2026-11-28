// @vitest-environment jsdom
/** Journal table delete: asks for confirmation; disabled on a Hard Stop locked day. */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, act, within } from "@testing-library/react";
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
const toastSpy = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", async () => (await import("@/test-utils/componentMocks")).sonnerMock(toastSpy as never));
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/i18n/routing", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  Link: ({ children }: { children: React.ReactNode }) => children,
}));

const ACC = { id: "acc-1", name: "A", initialBalance: 50_000, rules: {} } as unknown as Account;
const LOCKING = { ...ACC, rules: { maxDailyLoss: 100, maxDailyLossType: "$", enableHardStop: true } } as unknown as Account;
const trade = (o: Partial<Trade> = {}): Trade => ({
  id: "t-1", accountId: "acc-1", asset: "MNQ", lotSize: 1, pnl: -150, result: "Loss", setup: "Breakout",
  confluences: [], emotion: "Calm", mistake: "None", notes: "", date: "2020-01-02T10:00:00.000Z",
  riskAmount: 100, rMultiple: -1.5, riskIsEstimated: false, ...o,
});

let deleteTrade: ReturnType<typeof vi.fn>;

beforeAll(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  mock.current = createSupabaseMock();
  installDomStubs();
});

async function renderJournal(account: Account, ...rows: Trade[]) {
  const { useAuthStore } = await import("@/store/useAuthStore");
  const { usePreferenceStore } = await import("@/store/usePreferenceStore");
  const { useAccountStore } = await import("@/store/useAccountStore");
  const { useTradeStore } = await import("@/store/useTradeStore");
  useAuthStore.setState({ user: { id: "user-1" } as never });
  usePreferenceStore.setState({ preferences: { timezone: "UTC" } as never, prefsLoaded: true, fetchPreferences: vi.fn(async () => {}) } as never);
  useAccountStore.setState({ accounts: [account], activeAccountId: "acc-1" });
  useTradeStore.setState({ trades: rows, deleteTrade } as never);
  const { default: JournalPage } = await import("@/app/[locale]/journal/page");
  render(<JournalPage />);
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  return screen.queryAllByTitle("Journal.delete_trade_tip")[0];
}

const confirmDelete = () =>
  act(async () => {
    fireEvent.click(within(screen.getByRole("alertdialog")).getByText("Common.delete"));
  });

beforeEach(() => {
  localStorage.clear();
  deleteTrade = vi.fn(async () => {});
  toastSpy.success.mockClear();
  toastSpy.error.mockClear();
});

describe("journal table delete", () => {
  it("cancel does not delete", async () => {
    fireEvent.click(await renderJournal(ACC, trade()));
    const { useFormOverlayStore } = await import("@/store/useFormOverlayStore");
    expect(useFormOverlayStore.getState().isAnyOpen).toBe(true); // hotkey N stays blocked
    fireEvent.click(within(screen.getByRole("alertdialog")).getByText("Common.cancel"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(deleteTrade).not.toHaveBeenCalled();
  });

  it("confirm deletes that trade", async () => {
    fireEvent.click(await renderJournal(ACC, trade()));
    expect(deleteTrade).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(screen.getByRole("alertdialog")).getByText("Common.delete"));
    });
    expect(deleteTrade).toHaveBeenCalledExactlyOnceWith("t-1");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("is disabled on a Hard Stop locked day", async () => {
    await renderJournal(LOCKING, trade({ date: new Date().toISOString() }));
    const button = screen.getByTitle("HardStop.deleteBlocked");
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(deleteTrade).not.toHaveBeenCalled();
  });

  it.each([
    ["HardStopError", "HardStop.deleteBlocked"],
    ["generic", "Journal.failed_to_delete"],
  ])("rejected delete (%s) shows its error and re-enables the button", async (kind, message) => {
    const { HardStopError } = await import("@/store/useTradeStore");
    deleteTrade = vi.fn(async () => {
      throw kind === "generic" ? new Error("boom") : new (HardStopError as unknown as new () => Error)();
    });
    const button = await renderJournal(ACC, trade());
    fireEvent.click(button);
    await confirmDelete();
    expect(toastSpy.error).toHaveBeenCalledExactlyOnceWith(message);
    expect(toastSpy.success).not.toHaveBeenCalled();
    expect(button).toBeEnabled();
  });

  it("cannot delete the same row again while the delete is pending", async () => {
    let finish!: () => void;
    deleteTrade = vi.fn(() => new Promise<void>((r) => { finish = r; }));
    const button = await renderJournal(ACC, trade(), trade({ id: "t-2" }));
    fireEvent.click(button);
    await confirmDelete();
    expect(button).toBeDisabled();
    expect(screen.getAllByTitle("Journal.delete_trade_tip")[1]).toBeEnabled();
    await act(async () => finish());
    expect(button).toBeEnabled();
  });

  it("falls back to the last page after deleting its only row", async () => {
    const { useTradeStore } = await import("@/store/useTradeStore");
    deleteTrade = vi.fn(async (id: string) => {
      useTradeStore.setState({ trades: useTradeStore.getState().trades.filter((t) => t.id !== id) });
    });
    await renderJournal(ACC, ...Array.from({ length: 31 }, (_, i) => trade({ id: `t-${i}` })));
    fireEvent.click(screen.getByText(/Journal\.pagination_next/));
    expect(screen.getAllByTitle("Journal.delete_trade_tip")).toHaveLength(1);
    fireEvent.click(screen.getByTitle("Journal.delete_trade_tip"));
    await confirmDelete();
    expect(screen.getAllByTitle("Journal.delete_trade_tip")).toHaveLength(30);
  });

  it("opens details from a keyboard-reachable asset button", async () => {
    await renderJournal(ACC, trade());
    const open = screen.getByRole("button", { name: /Journal\.open_trade_details/ });
    expect(open).toHaveAttribute("type", "button");
    fireEvent.click(open);
    expect(screen.getByText(/TradeDetailsModal\.delete_log/)).toBeTruthy();
  });
});
