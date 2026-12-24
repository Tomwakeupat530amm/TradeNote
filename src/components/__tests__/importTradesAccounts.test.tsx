// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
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
const select = (name: string) => screen.getByLabelText(name) as HTMLSelectElement;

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

describe("import: several source accounts", () => {
  const FIVE = ["APEX-1", "X-2", "X-3", "X-4", "X-5"];

  it("imports two mapped accounts and leaves unselected / skipped ones out", async () => {
    const importSpy = vi.fn(ok);
    useTradeStore.setState({ importTrades: importSpy });
    upload(ninja(FIVE));
    await screen.findByTestId("csv-account-mapping");
    expect(select("APEX-1").value).toBe("acc-1"); // name match
    expect(select("X-2").value).toBe(""); // unselected imports nothing
    fireEvent.change(select("X-2"), { target: { value: "acc-2" } });
    fireEvent.change(select("X-3"), { target: { value: "skip" } });
    await waitFor(() => expect(submit().disabled).toBe(false));
    fireEvent.click(submit());
    await waitFor(() => expect(toastSpy.success).toHaveBeenCalledTimes(1));
    expect(importSpy.mock.calls.map(([id, items]) => [id, items.length])).toEqual([
      ["acc-1", 1],
      ["acc-2", 1],
    ]);
    // the choice is remembered for next time, keyed by a hash of the name
    expect(localStorage.getItem("tradenote.csvAccountMap")).not.toContain("X-2");
  });

  it("imports nothing when no account is selected", async () => {
    upload(ninja(["X-1", "X-2"]));
    await screen.findByTestId("csv-account-mapping");
    expect(submit().disabled).toBe(true);
  });

  it("says which account failed and still imports the other", async () => {
    const importSpy = vi.fn(async (id: string, items: NewTradeInput[]) => {
      if (id === "acc-1") throw new Error("boom");
      return ok(id, items);
    });
    useTradeStore.setState({ importTrades: importSpy });
    upload(ninja(["APEX-1", "APEX-2"]));
    await waitFor(() => expect(submit().disabled).toBe(false));
    fireEvent.click(submit());
    await waitFor(() => expect(toastSpy.warning).toHaveBeenCalledTimes(1));
    expect(toastSpy.warning).toHaveBeenCalledWith("CsvImport.toast_accounts_failed"); // mock t() drops values
    expect(importSpy).toHaveBeenCalledTimes(2);
  });

  it("blocks the import when another account's trades cannot be loaded", async () => {
    db.error = { code: "500" };
    upload(ninja(["APEX-1", "APEX-2"]));
    await screen.findByText(/history_error|Không tải|Could not load/);
    expect(submit().disabled).toBe(true);
  });
});

describe("import: archived account", () => {
  it("never preselects or offers an archived account remembered from before a reset", async () => {
    upload(ninja(["X-1", "X-2"]));
    await screen.findByTestId("csv-account-mapping");
    fireEvent.change(select("X-1"), { target: { value: "acc-2" } });
    await waitFor(() => expect(submit().disabled).toBe(false));
    useTradeStore.setState({ importTrades: vi.fn(ok) });
    fireEvent.click(submit());
    await waitFor(() => expect(toastSpy.success).toHaveBeenCalled());
    cleanup();

    const archived = { ...ACCOUNTS[1], rules: { ...ACCOUNTS[1].rules, archived: true } };
    useAccountStore.setState({ accounts: [ACCOUNTS[0], archived] });
    upload(ninja(["X-1", "X-2"]));
    await screen.findByTestId("csv-account-mapping");
    expect(select("X-1").value).toBe("");
    expect([...select("X-1").options].map((o) => o.value)).not.toContain("acc-2");
  });
});

describe("import: rules of each target account", () => {
  it("adds Bulenox fees and skips stored Tradovate fills only for the account they belong to", async () => {
    useAccountStore.setState({ accounts: [account("acc-1", "Bulenox-1"), account("acc-2", "APEX-2")] });
    db.rows = [
      { id: "s1", account_id: "acc-2", asset: "MES", pnl: 5, date: "2026-12-01T00:00:00Z", external_id: "tradovate:3-4" },
    ];
    const importSpy = vi.fn(ok);
    useTradeStore.setState({ importTrades: importSpy });
    upload(
      [
        "symbol,Account,buyFillId,sellFillId,qty,buyPrice,sellPrice,pnl,boughtTimestamp,soldTimestamp",
        "MNQZ6,Bulenox-1,1,2,1,1,2,$100.00,12/21/2026 10:00:00,12/21/2026 10:05:00",
        "MNQZ6,APEX-2,3,4,1,1,2,$100.00,12/21/2026 10:00:00,12/21/2026 10:05:00",
      ].join("\n"),
    );
    await waitFor(() => expect(screen.getByTestId("csv-stat-duplicates").textContent).toBe("1"));
    fireEvent.click(submit());
    await waitFor(() => expect(importSpy).toHaveBeenCalledTimes(2));
    expect(importSpy.mock.calls.map(([id, items]) => [id, items[0].fee])).toEqual([
      ["acc-1", 1.88],
      ["acc-2", 0],
    ]);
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
    expect(screen.queryByTestId("csv-account-mapping")).toBeNull();
    expect(screen.getByTestId("csv-stat-ready").textContent).toBe("1");
    fireEvent.click(screen.getByRole("button", { pressed: false }));
    expect(screen.getByTestId("csv-stat-ready").textContent).toBe("2");
    fireEvent.click(submit());
    await waitFor(() => expect(toastSpy.success).toHaveBeenCalled());
    expect(importSpy.mock.calls[0][1]).toHaveLength(2);
  });
});
