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

  it("shows Vest open fills warning and Hard Stop preview warning, and allows switching to Generic mapping", async () => {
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
    expect(screen.getByTestId("csv-hardstop-warning")).toBeInTheDocument();
    expect(screen.getByTestId("csv-stat-ready")).toHaveTextContent("1"); // past trade allowed
    expect(screen.getByTestId("csv-stat-locked")).toHaveTextContent("1"); // today trade blocked

    // Switch adapter manually to Generic -> column mapping controls render
    fireEvent.change(screen.getByTestId("csv-adapter-select"), { target: { value: "generic" } });
    expect(screen.getByTestId("csv-generic-mapping")).toBeInTheDocument();
  });
});
