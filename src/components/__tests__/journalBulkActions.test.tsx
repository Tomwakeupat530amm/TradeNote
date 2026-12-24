// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, act, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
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
const toastSpy = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("sonner", async () => (await import("@/test-utils/componentMocks")).sonnerMock(toastSpy as never));
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/i18n/routing", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  Link: ({ children }: { children: React.ReactNode }) => children,
}));

const ACC = {
  id: "acc-1",
  name: "Prop 50K",
  initialBalance: 50_000,
  rules: { defaultRiskType: "$", defaultRiskValue: 100 },
} as unknown as Account;

const LOCKING_ACC = {
  ...ACC,
  rules: { maxDailyLoss: 100, maxDailyLossType: "$", enableHardStop: true, defaultRiskType: "$", defaultRiskValue: 100 },
} as unknown as Account;

const PAST_ISO = "2020-01-02T10:00:00.000Z";
const makeTrade = (o: Partial<Trade> = {}): Trade => ({
  id: "t-1",
  accountId: "acc-1",
  asset: "MNQ",
  lotSize: 1,
  pnl: 200,
  result: "Win",
  setup: "Breakout",
  confluences: [],
  emotion: "Calm",
  mistake: "None",
  notes: "",
  date: PAST_ISO,
  riskAmount: null,
  rMultiple: null,
  riskIsEstimated: false,
  ...o,
});

let bulkUpdateTrades: ReturnType<typeof vi.fn>;
let bulkDeleteTrades: ReturnType<typeof vi.fn>;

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
  usePreferenceStore.setState({
    preferences: { timezone: "UTC", mistakeTags: ["Custom Mistake"], psychologyTags: ["Focused"] } as never,
    prefsLoaded: true,
    fetchPreferences: vi.fn(async () => {}),
  } as never);
  useAccountStore.setState({ accounts: [account], activeAccountId: account.id });
  useTradeStore.setState({ trades: rows, bulkUpdateTrades, bulkDeleteTrades } as never);
  const { default: JournalPage } = await import("@/app/[locale]/journal/page");
  render(<JournalPage />);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}

beforeEach(() => {
  localStorage.clear();
  bulkUpdateTrades = vi.fn(async (ids: readonly string[]) => ({
    updatedCount: ids.length,
    skippedLockedCount: 0,
    errorCount: 0,
  }));
  bulkDeleteTrades = vi.fn(async (ids: readonly string[]) => ({
    deletedCount: ids.length,
    skippedLockedCount: 0,
    errorCount: 0,
  }));
  toastSpy.success.mockClear();
  toastSpy.error.mockClear();
  toastSpy.warning.mockClear();
  toastSpy.info.mockClear();
});

describe("Journal multi-select and bulk actions", () => {
  it("hides bulk toolbar when 0 rows selected and clicking row checkbox does NOT open TradeDetailsModal", async () => {
    await renderJournal(ACC, makeTrade({ id: "t-1", asset: "MNQ" }), makeTrade({ id: "t-2", asset: "XAUUSD" }));

    expect(screen.queryByTestId("journal-bulk-toolbar")).toBeNull();

    const rowCheckbox = screen.getByTestId("journal-select-row-t-1") as HTMLInputElement;
    fireEvent.click(rowCheckbox);

    expect(rowCheckbox.checked).toBe(true);
    expect(screen.getByTestId("journal-bulk-toolbar")).toBeInTheDocument();
    expect(screen.queryByText(/TradeDetailsModal\.delete_log/)).toBeNull();

    // Header select-all should be indeterminate when 1 of 2 is selected
    const selectAll = screen.getByTestId("journal-select-all") as HTMLInputElement;
    expect(selectAll.checked).toBe(false);
    expect(selectAll.indeterminate).toBe(true);

    // Click select-all -> selects both; click again -> clears all
    fireEvent.click(selectAll);
    expect(selectAll.checked).toBe(true);
    expect(selectAll.indeterminate).toBe(false);
    expect((screen.getByTestId("journal-select-row-t-2") as HTMLInputElement).checked).toBe(true);

    fireEvent.click(selectAll);
    expect(screen.queryByTestId("journal-bulk-toolbar")).toBeNull();
  });

  it("bulk updates mistake, emotion, risk amount (with 1R chip), and clears risk to Unrated", async () => {
    await renderJournal(ACC, makeTrade({ id: "t-1", asset: "MNQ" }), makeTrade({ id: "t-2", asset: "ES" }));

    fireEvent.click(screen.getByTestId("journal-select-all"));

    // Set Mistake
    await act(async () => {
      fireEvent.change(screen.getByTestId("journal-bulk-mistake-select"), { target: { value: "Early Entry" } });
    });
    expect(bulkUpdateTrades).toHaveBeenCalledWith(["t-1", "t-2"], { mistake: "Early Entry" });
    expect(toastSpy.success).toHaveBeenCalledWith("Journal.bulk_update_success");

    // Set Emotion
    await act(async () => {
      fireEvent.change(screen.getByTestId("journal-bulk-emotion-select"), { target: { value: "FOMO" } });
    });
    expect(bulkUpdateTrades).toHaveBeenCalledWith(["t-1", "t-2"], { emotion: "FOMO" });

    // Click 1R quick chip to fill input, then Apply
    const chip1R = screen.getByTestId("journal-bulk-risk-1r");
    fireEvent.click(chip1R);
    expect((screen.getByTestId("journal-bulk-risk-input") as HTMLInputElement).value).toBe("100");

    await act(async () => {
      fireEvent.click(screen.getByTestId("journal-bulk-risk-apply"));
    });
    expect(bulkUpdateTrades).toHaveBeenCalledWith(["t-1", "t-2"], { riskAmount: 100 });

    // Clear risk to Unrated (null)
    await act(async () => {
      fireEvent.click(screen.getByTestId("journal-bulk-risk-clear"));
    });
    expect(bulkUpdateTrades).toHaveBeenCalledWith(["t-1", "t-2"], { riskAmount: null });
  });

  it("opens bulk delete confirmation modal, notes Hard-Stop locked trades, and reports partial skip toast", async () => {
    const todayIso = new Date().toISOString();
    bulkDeleteTrades = vi.fn(async () => ({
      deletedCount: 1,
      skippedLockedCount: 1,
      errorCount: 0,
    }));

    await renderJournal(
      LOCKING_ACC,
      makeTrade({ id: "locked-today", pnl: -150, result: "Loss", date: todayIso }),
      makeTrade({ id: "past-ok", pnl: 200, result: "Win", date: PAST_ISO }),
    );

    fireEvent.click(screen.getByTestId("journal-select-all"));
    fireEvent.click(screen.getByTestId("journal-bulk-delete-btn"));

    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByText(/Journal\.bulk_delete_confirm_locked_note/)).toBeInTheDocument();

    // Cancel does not call bulkDeleteTrades
    fireEvent.click(within(dialog).getByText("Common.cancel"));
    expect(bulkDeleteTrades).not.toHaveBeenCalled();

    // Re-open and confirm
    fireEvent.click(screen.getByTestId("journal-bulk-delete-btn"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("journal-bulk-delete-confirm"));
    });

    expect(bulkDeleteTrades).toHaveBeenCalledWith(["locked-today", "past-ok"]);
    expect(toastSpy.warning).toHaveBeenCalledWith("Journal.bulk_delete_partial");
    expect(screen.queryByTestId("journal-bulk-toolbar")).toBeNull();
  });

  it("prunes selection automatically when search filter narrows visible trades", async () => {
    await renderJournal(ACC, makeTrade({ id: "t-1", asset: "MNQ" }), makeTrade({ id: "t-2", asset: "BTCUSD" }));

    fireEvent.click(screen.getByTestId("journal-select-row-t-1"));
    fireEvent.click(screen.getByTestId("journal-select-row-t-2"));
    expect(screen.getByTestId("journal-bulk-toolbar")).toBeInTheDocument();

    const searchInput = screen.getByPlaceholderText("Journal.search_symbol_placeholder");
    fireEvent.change(searchInput, { target: { value: "BTC" } });

    // Only t-2 remains visible and selected; applying an update only sends ["t-2"]
    await act(async () => {
      fireEvent.change(screen.getByTestId("journal-bulk-mistake-select"), { target: { value: "Chasing" } });
    });
    expect(bulkUpdateTrades).toHaveBeenCalledWith(["t-2"], { mistake: "Chasing" });
  });

  it("EN and VI message catalogs include matching Journal bulk action translations", () => {
    const en = JSON.parse(readFileSync(path.join(process.cwd(), "messages/en.json"), "utf8"));
    const viMsg = JSON.parse(readFileSync(path.join(process.cwd(), "messages/vi.json"), "utf8"));
    const keys = [
      "bulk_select_all",
      "bulk_deselect_all",
      "bulk_select_trade",
      "bulk_selected_count",
      "bulk_clear",
      "bulk_set_mistake",
      "bulk_set_emotion",
      "bulk_risk_placeholder",
      "bulk_risk_apply",
      "bulk_risk_1r_chip",
      "bulk_risk_clear",
      "bulk_delete_btn",
      "bulk_delete_confirm_title",
      "bulk_delete_confirm_desc",
      "bulk_delete_confirm_locked_note",
      "bulk_update_success",
      "bulk_update_partial",
      "bulk_update_all_locked",
      "bulk_delete_success",
      "bulk_delete_partial",
      "bulk_delete_all_locked",
    ];
    for (const key of keys) {
      expect(en.Journal[key], `en.Journal.${key}`).toBeTruthy();
      expect(viMsg.Journal[key], `vi.Journal.${key}`).toBeTruthy();
    }
  });
});

describe("Journal trade list on a phone", () => {
  it("hides only the extra columns below sm", async () => {
    await renderJournal(ACC, makeTrade({ side: "Long", session: "London", rMultiple: 2 }));
    const row = screen.getByTestId("journal-select-row-t-1").closest("tr")!;
    const hidden = (el: Element) => el.closest(".hidden") !== null;
    const q = within(row);
    for (const el of [q.getByText("London"), q.getByText("(1L)"), q.getByText("Calm")]) {
      expect(hidden(el)).toBe(true);
    }
    for (const el of [
      q.getByTestId("journal-select-row-t-1"), q.getByText("Jan 2, 2020", { exact: false }), q.getByText("MNQ"),
      q.getByText("+$200.00"), q.getByText("+2.00R"), q.getByTitle("Journal.edit_trade"),
    ]) {
      expect(hidden(el)).toBe(false);
    }
  });
});
