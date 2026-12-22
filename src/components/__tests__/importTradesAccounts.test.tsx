// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { installDomStubs } from "@/test-utils/componentMocks";
import { memoryStorage } from "@/store/__tests__/storeTestHarness";
import { useAccountStore, type Account } from "@/store/useAccountStore";
import { useTradeStore, type Trade, type NewTradeInput } from "@/store/useTradeStore";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { ImportTradesModal } from "@/components/ImportTradesModal";

const toastSpy = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
const db = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], error: null as null | { code: string } }));

vi.mock("@/lib/supabase", () => {
  // One page of rows, then an empty page.
  const from = () => {
    let paged = false;
    const q = {
      select: () => q,
      in: () => q,
      order: () => q,
      or: () => ((paged = true), q),
      limit: async () => ({ data: db.error ? null : paged ? [] : db.rows, error: db.error }),
    };
    return q;
  };
  const auth = { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) };
  return { supabase: { from, auth } };
});
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("sonner", () => ({ toast: toastSpy }));

const account = (id: string, name: string): Account => ({
  id,
  name,
  type: "Evaluation",
  initialBalance: 50000,
  rules: {
    trailingMaxDrawdown: 2000,
    enableHardStop: false,
    maxDailyLoss: 500,
    maxDailyLossType: "$",
    defaultRiskType: "$",
    defaultRiskValue: 100,
  },
});
const ACCOUNTS = [account("acc-1", "APEX-1"), account("acc-2", "APEX-2")];

const ninja = (names: string[]) =>
  [
    "Instrument,Account,Market pos.,Qty,Exit time,Profit,Commission,Trade number",
    ...names.map((n, i) => `MNQ 03-27,${n},Long,1,2026-12-21 15:0${i}:00,-400,0,${i + 1}`),
  ].join("\n");

const ok = async (_id: string, items: NewTradeInput[]) => ({
  insertedCount: items.length,
  skippedDuplicateCount: 0,
  skippedLockedCount: 0,
  errorCount: 0,
});

function upload(content: string) {
  render(<ImportTradesModal isOpen onClose={() => {}} />);
  const file = new File([content], "a.csv", { type: "text/csv" });
  Object.defineProperty(file, "text", { value: async () => content });
  fireEvent.change(screen.getByTestId("csv-file-input"), { target: { files: [file] } });
}
const submit = () => screen.getByTestId("csv-import-submit") as HTMLButtonElement;

beforeAll(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  installDomStubs();
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  db.rows = [];
  db.error = null;
  useAccountStore.setState({ accounts: ACCOUNTS, activeAccountId: "acc-1" });
  usePreferenceStore.setState({ preferences: { timezone: "UTC", privacyMode: false } as never, prefsLoaded: true });
  useTradeStore.setState({
    trades: [],
    isLoading: false,
    loadError: null,
    isFullyLoaded: true,
    loadedAccountId: "acc-1",
    fetchTrades: vi.fn(async () => {}),
  });
});

describe("import: trade already logged by hand", () => {
  const hand: Trade = {
    id: "h1",
    accountId: "acc-1",
    asset: "MNQ",
    lotSize: 1,
    pnl: -400,
    result: "Loss",
    setup: "Unrated",
    confluences: [],
    emotion: "Unrated",
    mistake: "Unrated",
    notes: "",
    date: "2026-12-21T12:00:00.000Z",
    riskAmount: null,
    rMultiple: null,
    riskIsEstimated: false,
  };

  it("skips one of two equal rows, and one tap brings it back", async () => {
    const importSpy = vi.fn(ok);
    useTradeStore.setState({ trades: [hand], importTrades: importSpy });
    upload(ninja(["APEX-1", "APEX-1"]));
    await screen.findByTestId("csv-manual-skipped");
    expect(screen.getByTestId("csv-stat-ready").textContent).toBe("1");
    fireEvent.click(screen.getByRole("button", { pressed: false }));
    expect(screen.getByTestId("csv-stat-ready").textContent).toBe("2");
    fireEvent.click(submit());
    await waitFor(() => expect(toastSpy.success).toHaveBeenCalled());
    expect(importSpy.mock.calls[0][1]).toHaveLength(2);
  });
});
