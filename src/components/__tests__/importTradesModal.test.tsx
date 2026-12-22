// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { installDomStubs } from "@/test-utils/componentMocks";
import { memoryStorage, createSupabaseMock } from "@/store/__tests__/storeTestHarness";
import { useAccountStore, type Account } from "@/store/useAccountStore";
import { useTradeStore, type Trade, type NewTradeInput } from "@/store/useTradeStore";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { ImportTradesModal } from "@/components/ImportTradesModal";

const toastSpy = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/lib/supabase", async () => {
  const { createSupabaseMock: make } = await import("@/store/__tests__/storeTestHarness");
  return { supabase: make().client };
});
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("sonner", () => ({ toast: toastSpy }));

const ACC: Account = {
  id: "acc-1",
  name: "Topstep 50K",
  type: "Evaluation",
  initialBalance: 50000,
  rules: {
    trailingMaxDrawdown: 2000,
    enableHardStop: true,
    maxDailyLoss: 500,
    maxDailyLossType: "$",
    defaultRiskType: "$",
    defaultRiskValue: 100,
  },
};

function makeCsvFile(name: string, content: string): File {
  const file = new File([content], name, { type: "text/csv" });
  Object.defineProperty(file, "text", {
    value: async () => content,
    configurable: true,
  });
  return file;
}

beforeAll(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  createSupabaseMock();
  installDomStubs();
});

beforeEach(() => {
  toastSpy.success.mockClear();
  toastSpy.error.mockClear();
  toastSpy.warning.mockClear();
  toastSpy.info.mockClear();

  useAccountStore.setState({ accounts: [ACC], activeAccountId: ACC.id });
  usePreferenceStore.setState({
    preferences: { timezone: "UTC", privacyMode: false } as never,
    prefsLoaded: true,
  });
  useTradeStore.setState({
    trades: [],
    isLoading: false,
    isLoadingMore: false,
    loadError: null,
    isFullyLoaded: true,
    loadedAccountId: ACC.id,
  });
});

describe("ImportTradesModal", () => {
  it("auto-detects TopstepX CSV, flags duplicates, keeps risk checkbox unchecked (Unrated=null), and imports on submit", async () => {
    const existing: Trade = {
      id: "ex-1",
      accountId: ACC.id,
      asset: "MNQZ26",
      lotSize: 1,
      pnl: 98.26,
      result: "Win",
      setup: "Unrated",
      confluences: [],
      emotion: "Unrated",
      mistake: "Unrated",
      notes: "",
      date: "2026-10-14T14:45:00.000Z",
      riskAmount: null,
      rMultiple: null,
      riskIsEstimated: false,
      externalId: "topstepx:9001",
    };
    const importSpy = vi.fn(async (_accountId: string, items: NewTradeInput[]) => ({
      insertedCount: items.length - 1,
      skippedDuplicateCount: 1,
      skippedLockedCount: 0,
      errorCount: 0,
    }));
    useTradeStore.setState({ trades: [existing], importTrades: importSpy });

    const onClose = vi.fn();
    render(<ImportTradesModal isOpen onClose={onClose} />);

    const csv = [
      "Id,ContractName,EnteredAt,ExitedAt,EntryPrice,ExitPrice,Fees,PnL,Size,Type,TradeDay,Commissions",
      "9001,MNQZ26,10/14/2026 09:30:00 -05:00,10/14/2026 09:45:00 -05:00,20100,20150,1.24,100.00,1,Long,10/14/2026,0.50",
      "9002,MNQZ26,10/14/2026 10:00:00 -05:00,10/14/2026 10:10:00 -05:00,20150,20175,1.24,-50.00,1,Short,10/14/2026,0.50",
    ].join("\n");

    fireEvent.change(screen.getByTestId("csv-file-input"), {
      target: { files: [makeCsvFile("topstep.csv", csv)] },
    });

    await waitFor(() => {
      expect(screen.getByTestId("csv-file-name")).toHaveTextContent("topstep.csv");
    });

    expect(screen.getByTestId("csv-adapter-select")).toHaveValue("topstepx");
    expect(screen.getByTestId("csv-stat-ready")).toHaveTextContent("1");
    expect(screen.getByTestId("csv-stat-duplicates")).toHaveTextContent("1");

    // Default risk checkbox MUST be unchecked by default
    const riskCheckbox = screen.getByTestId("csv-apply-default-risk") as HTMLInputElement;
    expect(riskCheckbox.checked).toBe(false);

    fireEvent.click(screen.getByTestId("csv-import-submit"));

    await waitFor(() => {
      expect(importSpy).toHaveBeenCalledTimes(1);
    });
    const passedItems = importSpy.mock.calls[0][1];
    expect(passedItems).toHaveLength(2);
    expect(passedItems[0].riskAmount).toBeNull();
    expect(passedItems[1].riskAmount).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("applies optional custom/1R default risk ONLY when user checks the opt-in checkbox", async () => {
    const importSpy = vi.fn(async (_accountId: string, items: NewTradeInput[]) => ({
      insertedCount: items.length,
      skippedDuplicateCount: 0,
      skippedLockedCount: 0,
      errorCount: 0,
    }));
    useTradeStore.setState({ importTrades: importSpy });

    render(<ImportTradesModal isOpen onClose={() => {}} />);

    const csv = [
      "Id,ContractName,EnteredAt,ExitedAt,Fees,PnL,Size,Type",
      "9005,MNQ,2026-10-10T10:00:00Z,2026-10-10T10:15:00Z,1.50,150,1,Long",
    ].join("\n");

    fireEvent.change(screen.getByTestId("csv-file-input"), {
      target: { files: [makeCsvFile("t.csv", csv)] },
    });

    await waitFor(() => expect(screen.getByTestId("csv-apply-default-risk")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("csv-apply-default-risk"));
    fireEvent.click(screen.getByTestId("csv-use-account-1r"));
    expect((screen.getByTestId("csv-default-risk-input") as HTMLInputElement).value).toBe("100");

    fireEvent.click(screen.getByTestId("csv-import-submit"));
    await waitFor(() => expect(importSpy).toHaveBeenCalledTimes(1));
    expect(importSpy.mock.calls[0][1][0].riskAmount).toBe(100);
  });

  it("shows Vest open fills warning, keeps locked-day rows importable, and allows switching to Generic mapping", async () => {
    const todayIso = new Date().toISOString();
    const pastIso = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();

    useTradeStore.setState({
      trades: [
        {
          id: "loss-1",
          accountId: ACC.id,
          asset: "BTC-PERP",
          lotSize: 1,
          pnl: -600,
          result: "Loss",
          setup: "Unrated",
          confluences: [],
          emotion: "Unrated",
          mistake: "Unrated",
          notes: "",
          date: todayIso,
          riskAmount: null,
          rMultiple: null,
          riskIsEstimated: false,
        },
      ],
    });

    render(<ImportTradesModal isOpen onClose={() => {}} />);

    const vestCsv = [
      "fillId,symbol,side,qty,price,fee,funding,timestamp",
      `f1,BTC-PERP,BUY,1,60000,5,0,${pastIso}`,
      `f2,BTC-PERP,SELL,1,60200,5,0,${pastIso}`,
      `f3,BTC-PERP,BUY,1,60000,5,0,${todayIso}`,
      `f4,BTC-PERP,SELL,1,60100,5,0,${todayIso}`,
      `f5,ETH-PERP,BUY,2,2500,2,0,${todayIso}`,
    ].join("\n");

    fireEvent.change(screen.getByTestId("csv-file-input"), {
      target: { files: [makeCsvFile("vest.csv", vestCsv)] },
    });

    await waitFor(() => expect(screen.getByTestId("csv-vest-open-warning")).toBeInTheDocument());
    expect(screen.getByTestId("csv-stat-ready")).toHaveTextContent("2"); // past and locked-day trades

    // Switch adapter manually to Generic -> column mapping controls render
    fireEvent.change(screen.getByTestId("csv-adapter-select"), { target: { value: "generic" } });
    expect(screen.getByTestId("csv-generic-mapping")).toBeInTheDocument();
  });

  it("auto-detects Better Vest CSV, previews display asset and accurate 6-decimal totals, preserves null risk, and deduplicates by trade_id", async () => {
    const existing: Trade = {
      id: "bv-ex-1",
      accountId: ACC.id,
      asset: "NAS100-PERP",
      lotSize: 0.5,
      pnl: -6.615663,
      result: "Loss",
      setup: "Unrated",
      confluences: [],
      emotion: "Unrated",
      mistake: "Unrated",
      notes: "Stop Loss",
      date: "2026-12-16T17:18:46.872Z",
      riskAmount: 6.125,
      rMultiple: -1.08,
      riskIsEstimated: false,
      externalId: "better_vest:bv-101",
    };
    const importSpy = vi.fn(async (_accountId: string, items: NewTradeInput[]) => ({
      insertedCount: items.length - 1,
      skippedDuplicateCount: 1,
      skippedLockedCount: 0,
      errorCount: 0,
    }));
    useTradeStore.setState({ trades: [existing], importTrades: importSpy });

    const onClose = vi.fn();
    render(<ImportTradesModal isOpen onClose={onClose} />);

    // 3 rows whose exact net sum = -6.615663 + 10.004400 + 10.004400 = +13.393137 -> displays +$13.39
    // (Whereas per-row round2 would have summed -6.62 + 10.00 + 10.00 = +13.38 — 1 cent drift!)
    const bvCsv = [
      "close_time_et,close_time_utc,open_time_et,vest_day,account,account_id,account_plan,symbol,display,side,qty,entry_price,exit_price,points,gross,fee,funding,net,risk_usd,risk_pts,planned_rr,r_multiple,held_seconds,exit_reason,tags,note,trade_id",
      '2026-12-16 12:18:46,2026-12-16T17:18:46.872Z,2026-12-16 11:59:24,2026-12-16,Eval 01,acct-1,"5K Eval, Silver",NDX-USD-PERP,NAS100-PERP,long,0.5,26277.75,26265.75,-12,-6,0.656794,0.041131,-6.615663,6.125,12.25,2,-1,1162,Stop Loss,,,bv-101',
      '2026-12-16 11:40:13,2026-12-16T16:40:13.819Z,2026-12-16 11:39:07,2026-12-16,Eval 01,acct-1,"5K Eval, Silver",NDX-USD-PERP,NAS100-PERP,long,0.5,26139,26160.3112,21.3112,10.6556,0.6512,0,10.0044,10.25,20.5,2,1,66,Take Profit,,Clean entry,bv-102',
      '2026-12-16 11:20:31,2026-12-16T16:20:31.728Z,2026-12-16 11:15:10,2026-12-16,Eval 01,acct-1,"5K Eval, Silver",NDX-USD-PERP,NAS100-PERP,short,0.5,26200,26178.6888,21.3112,10.6556,0.6512,0,10.0044,,,,,320,Self-requested,,,bv-103',
    ].join("\n");

    fireEvent.change(screen.getByTestId("csv-file-input"), {
      target: { files: [makeCsvFile("better-vest-sample.csv", bvCsv)] },
    });

    await waitFor(() => {
      expect(screen.getByTestId("csv-file-name")).toHaveTextContent("better-vest-sample.csv");
    });

    expect(screen.getByTestId("csv-adapter-select")).toHaveValue("better_vest");
    expect(screen.getByTestId("csv-detected-badge")).toHaveTextContent("adapter_better_vest");
    expect(screen.getByTestId("csv-stat-ready")).toHaveTextContent("2");
    expect(screen.getByTestId("csv-stat-duplicates")).toHaveTextContent("1");
    expect(screen.getAllByText("NAS100-PERP")).toHaveLength(3);
    // Exact 6-decimal total net (+13.393137) renders as +$13.39 (no cent drift)
    expect(screen.getByText("+$13.39")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("csv-import-submit"));
    await waitFor(() => expect(importSpy).toHaveBeenCalledTimes(1));

    const passedItems = importSpy.mock.calls[0][1];
    expect(passedItems).toHaveLength(3);
    expect(passedItems[0].pnl).toBe(-6.615663);
    expect(passedItems[0].riskAmount).toBe(6.125);
    expect(passedItems[1].notes).toBe("Take Profit — Clean entry");
    expect(passedItems[2].riskAmount).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows non-blocking amber account-mismatch warning when 5K Better Vest CSV is previewed against a 50K account, and hides it when compatible", async () => {
    const importSpy = vi.fn(async (_accountId: string, items: NewTradeInput[]) => ({
      insertedCount: items.length,
      skippedDuplicateCount: 0,
      skippedLockedCount: 0,
      errorCount: 0,
    }));
    useTradeStore.setState({ trades: [], importTrades: importSpy });

    const bvCsv = [
      "close_time_et,close_time_utc,account,account_plan,symbol,display,side,qty,gross,fee,funding,net,trade_id",
      '2026-12-16 12:18:46,2026-12-16T17:18:46.872Z,Eval 01,"5K Vest Capital Evaluation Fee | 10% Target",NDX-USD-PERP,NAS100-PERP,long,0.5,12,0.5,0,11.5,bv-warn-1',
    ].join("\n");

    // 1. Mismatch against Topstep 50K -> banner renders AND import remains enabled (non-blocking)
    const onClose = vi.fn();
    const { unmount } = render(<ImportTradesModal isOpen onClose={onClose} />);
    fireEvent.change(screen.getByTestId("csv-file-input"), {
      target: { files: [makeCsvFile("vest-5k.csv", bvCsv)] },
    });

    await waitFor(() => {
      expect(screen.getByTestId("import-account-mismatch-warning")).toBeInTheDocument();
    });
    const banner = screen.getByTestId("import-account-mismatch-warning");
    expect(banner).toHaveTextContent("5K Vest Capital Evaluation Fee | 10% Target");
    expect(banner).toHaveTextContent("Topstep 50K");
    expect(banner).toHaveTextContent("$50,000");

    const submitBtn = screen.getByTestId("csv-import-submit");
    expect(submitBtn).not.toBeDisabled();
    fireEvent.click(submitBtn);
    await waitFor(() => expect(importSpy).toHaveBeenCalledTimes(1));
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();

    // 2. Compatible $5,000 generic Account 01 -> no mismatch warning banner
    const ACC_5K: Account = {
      id: "acc-5k",
      name: "Account 01",
      type: "Evaluation",
      initialBalance: 5000,
      rules: { trailingMaxDrawdown: 300 },
    };
    useAccountStore.setState({ accounts: [ACC_5K], activeAccountId: ACC_5K.id });
    render(<ImportTradesModal isOpen onClose={() => {}} />);
    fireEvent.change(screen.getByTestId("csv-file-input"), {
      target: { files: [makeCsvFile("vest-5k.csv", bvCsv)] },
    });

    await waitFor(() => {
      expect(screen.getByTestId("csv-file-name")).toHaveTextContent("vest-5k.csv");
    });
    expect(screen.queryByTestId("import-account-mismatch-warning")).toBeNull();
  });

  it("offers the file time zone and Bulenox fees for a zone-less Tradovate file", async () => {
    useAccountStore.setState({ accounts: [{ ...ACC, name: "Bulenox 50K" }] });
    render(<ImportTradesModal isOpen onClose={vi.fn()} />);
    const csv = [
      "symbol,buyFillId,sellFillId,qty,buyPrice,sellPrice,pnl,boughtTimestamp,soldTimestamp",
      "MNQZ6,1,2,50,1,2,$100.00,10/15/2026 21:00:00,10/15/2026 21:50:00",
    ].join("\n");
    fireEvent.change(screen.getByTestId("csv-file-input"), { target: { files: [makeCsvFile("tv.csv", csv)] } });

    const zone = await screen.findByTestId("csv-source-tz");
    fireEvent.change(zone, { target: { value: "Asia/Bangkok" } });
    expect(screen.getByTestId("csv-source-tz-preview")).toHaveTextContent("source_tz_first_trade");
    expect(localStorage.getItem("csv_source_tz:tradovate")).toBe("Asia/Bangkok");
    expect((screen.getByTestId("csv-bulenox-fees") as HTMLInputElement).checked).toBe(true);
  });
});
