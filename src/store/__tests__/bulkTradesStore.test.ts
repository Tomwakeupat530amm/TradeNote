import { describe, it, expect, beforeEach, vi } from "vitest";
import { memoryStorage, type DbError } from "./storeTestHarness";

Object.defineProperty(globalThis, "localStorage", { value: memoryStorage(), configurable: true });

interface UpdateCall {
  payload: Record<string, unknown>;
  mode: "in" | "eq";
  ids: string[];
}

interface DeleteCall {
  mode: "in" | "eq";
  ids: string[];
}

const mockState = {
  updateCalls: [] as UpdateCall[],
  deleteCalls: [] as DeleteCall[],
  storageRemoveCalls: [] as string[][],
  events: [] as string[],
  updateError: null as ((call: UpdateCall) => DbError | null) | null,
  deleteError: null as ((call: DeleteCall) => DbError | null) | null,
};

const mockClient = {
  from: vi.fn((table: string) => {
    if (table !== "trades") {
      throw new Error(`unexpected table in bulkTradesStore test: ${table}`);
    }
    return {
      select: () => {
        const chain = {
          eq: () => chain,
          in: () => chain,
          gte: () => chain,
          lte: () => chain,
          limit: async () => ({ data: [], error: null }),
        };
        return chain;
      },
      update: (payload: Record<string, unknown>) => ({
        in: async (_col: string, ids: string[]) => {
          const call: UpdateCall = { payload, mode: "in", ids };
          mockState.updateCalls.push(call);
          mockState.events.push(`update:in:${ids.join(",")}`);
          return { error: mockState.updateError ? mockState.updateError(call) : null };
        },
        eq: async (_col: string, id: string) => {
          const call: UpdateCall = { payload, mode: "eq", ids: [id] };
          mockState.updateCalls.push(call);
          mockState.events.push(`update:eq:${id}`);
          return { error: mockState.updateError ? mockState.updateError(call) : null };
        },
      }),
      delete: () => ({
        in: async (_col: string, ids: string[]) => {
          const call: DeleteCall = { mode: "in", ids };
          mockState.deleteCalls.push(call);
          mockState.events.push(`delete:in:${ids.join(",")}`);
          return { error: mockState.deleteError ? mockState.deleteError(call) : null };
        },
        eq: async (_col: string, id: string) => {
          const call: DeleteCall = { mode: "eq", ids: [id] };
          mockState.deleteCalls.push(call);
          mockState.events.push(`delete:eq:${id}`);
          return { error: mockState.deleteError ? mockState.deleteError(call) : null };
        },
      }),
    };
  }),
  storage: {
    from: () => ({
      remove: async (paths: string[]) => {
        mockState.storageRemoveCalls.push(paths);
        mockState.events.push(`storage:remove:${paths.join(",")}`);
        return { data: null, error: null };
      },
    }),
  },
};

vi.mock("@/lib/supabase", () => ({ supabase: mockClient }));

const { useAuthStore } = await import("@/store/useAuthStore");
const { useAccountStore } = await import("@/store/useAccountStore");
const { usePreferenceStore } = await import("@/store/usePreferenceStore");
const { useTradeStore } = await import("@/store/useTradeStore");
import type { Trade } from "@/store/useTradeStore";

const TODAY_ISO = new Date().toISOString();
const PAST_ISO = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();

function makeTrade(overrides: Partial<Trade> = {}): Trade {
  return {
    id: "t-1",
    accountId: "acc-1",
    asset: "MNQ",
    lotSize: 1,
    pnl: 150,
    result: "Win",
    setup: "Breakout",
    confluences: [],
    emotion: "Calm",
    mistake: "None",
    notes: "",
    date: PAST_ISO,
    riskAmount: 100,
    rMultiple: 1.5,
    riskIsEstimated: true,
    session: "New York",
    ...overrides,
  };
}

describe("useTradeStore bulkUpdateTrades & bulkDeleteTrades", () => {
  beforeEach(() => {
    mockState.updateCalls = [];
    mockState.deleteCalls = [];
    mockState.storageRemoveCalls = [];
    mockState.events = [];
    mockState.updateError = null;
    mockState.deleteError = null;

    useAuthStore.setState({ user: { id: "user-1" } as never });
    usePreferenceStore.setState({
      preferences: { timezone: "UTC" } as never,
      prefsLoaded: true,
    });
    useAccountStore.setState({
      activeAccountId: "acc-1",
      accounts: [
        {
          id: "acc-1",
          name: "Topstep 50K",
          type: "Evaluation",
          initialBalance: 50_000,
          rules: {
            trailingMaxDrawdown: 2000,
            enableHardStop: true,
            maxDailyLoss: 500,
            maxDailyLossType: "$",
          },
        },
      ],
    });
    useTradeStore.setState({
      trades: [
        makeTrade({ id: "t-1", pnl: 200, riskAmount: null, rMultiple: null, riskIsEstimated: true }),
        makeTrade({ id: "t-2", pnl: -75, result: "Loss", riskAmount: 50, rMultiple: -1.5, riskIsEstimated: true }),
        makeTrade({ id: "t-3", pnl: 100, riskAmount: 100, rMultiple: 1, riskIsEstimated: false }),
      ],
      isLoading: false,
      isLoadingMore: false,
      loadError: null,
      isFullyLoaded: true,
      loadedAccountId: "acc-1",
    });
  });

  it("bulkUpdateTrades updates mistake and emotion in one batch and updates store atomically", async () => {
    const res = await useTradeStore.getState().bulkUpdateTrades(["t-1", "t-2", "t-1"], {
      mistake: "Early Entry",
      emotion: "FOMO",
    });

    expect(res).toEqual({ updatedCount: 2, skippedLockedCount: 0, errorCount: 0 });
    expect(mockState.updateCalls).toHaveLength(1);
    expect(mockState.updateCalls[0]).toEqual({
      payload: { mistake: "Early Entry", emotion: "FOMO" },
      mode: "in",
      ids: ["t-1", "t-2"],
    });

    const trades = useTradeStore.getState().trades;
    expect(trades.find((t) => t.id === "t-1")).toMatchObject({ mistake: "Early Entry", emotion: "FOMO" });
    expect(trades.find((t) => t.id === "t-2")).toMatchObject({ mistake: "Early Entry", emotion: "FOMO" });
    expect(trades.find((t) => t.id === "t-3")).toMatchObject({ mistake: "None", emotion: "Calm" });
  });

  it("bulkUpdateTrades recalculates r_multiple per trade and clears risk_is_estimated when riskAmount is patched", async () => {
    const res = await useTradeStore.getState().bulkUpdateTrades(["t-1", "t-2"], {
      riskAmount: 100,
    });

    expect(res).toEqual({ updatedCount: 2, skippedLockedCount: 0, errorCount: 0 });
    expect(mockState.updateCalls).toHaveLength(2);
    expect(mockState.updateCalls.find((c) => c.ids[0] === "t-1")?.payload).toEqual({
      risk_amount: 100,
      r_multiple: 2,
      risk_is_estimated: false,
    });
    expect(mockState.updateCalls.find((c) => c.ids[0] === "t-2")?.payload).toEqual({
      risk_amount: 100,
      r_multiple: -0.75,
      risk_is_estimated: false,
    });

    const t1 = useTradeStore.getState().trades.find((t) => t.id === "t-1");
    const t2 = useTradeStore.getState().trades.find((t) => t.id === "t-2");
    expect(t1).toMatchObject({ riskAmount: 100, rMultiple: 2, riskIsEstimated: false });
    expect(t2).toMatchObject({ riskAmount: 100, rMultiple: -0.75, riskIsEstimated: false });
  });

  it("bulkUpdateTrades sets riskAmount and rMultiple to null when clearing risk to Unrated", async () => {
    const res = await useTradeStore.getState().bulkUpdateTrades(["t-2"], { riskAmount: null });

    expect(res).toEqual({ updatedCount: 1, skippedLockedCount: 0, errorCount: 0 });
    expect(mockState.updateCalls[0].payload).toEqual({
      risk_amount: null,
      r_multiple: null,
      risk_is_estimated: false,
    });
    expect(useTradeStore.getState().trades.find((t) => t.id === "t-2")).toMatchObject({
      riskAmount: null,
      rMultiple: null,
      riskIsEstimated: false,
    });
  });

  it("Hard Stop compliance: allows mistake/emotion on locked day, but skips riskAmount changes on locked day while updating past-day trades", async () => {
    // Today has -$600 loss vs $500 Hard Stop limit -> today is LOCKED.
    useTradeStore.setState({
      trades: [
        makeTrade({ id: "locked-today", pnl: -600, result: "Loss", date: TODAY_ISO, riskAmount: 200, rMultiple: -3 }),
        makeTrade({ id: "past-day", pnl: 150, result: "Win", date: PAST_ISO, riskAmount: null, rMultiple: null }),
      ],
    });

    // 1. Psychology tags are in 052_hard_stop_trigger.sql allow-list -> both updated
    const psychRes = await useTradeStore.getState().bulkUpdateTrades(["locked-today", "past-day"], {
      mistake: "Revenge",
      emotion: "Fearful",
    });
    expect(psychRes).toEqual({ updatedCount: 2, skippedLockedCount: 0, errorCount: 0 });
    expect(useTradeStore.getState().trades.find((t) => t.id === "locked-today")?.mistake).toBe("Revenge");

    mockState.updateCalls = [];

    // 2. riskAmount is NOT in 052 allow-list -> locked-today skipped, past-day updated
    const riskRes = await useTradeStore.getState().bulkUpdateTrades(["locked-today", "past-day"], {
      riskAmount: 50,
    });
    expect(riskRes).toEqual({ updatedCount: 1, skippedLockedCount: 1, errorCount: 0 });
    expect(mockState.updateCalls).toHaveLength(1);
    expect(mockState.updateCalls[0].ids).toEqual(["past-day"]);
    expect(useTradeStore.getState().trades.find((t) => t.id === "locked-today")).toMatchObject({
      riskAmount: 200,
      rMultiple: -3,
    });
    expect(useTradeStore.getState().trades.find((t) => t.id === "past-day")).toMatchObject({
      riskAmount: 50,
      rMultiple: 3,
      riskIsEstimated: false,
    });
  });

  it("bulkDeleteTrades deletes unlocked trades in DB and removes screenshots ONLY AFTER DB delete succeeds", async () => {
    useTradeStore.setState({
      trades: [
        makeTrade({ id: "t-1", screenshotPath: "user-1/a.webp" }),
        makeTrade({ id: "t-2", screenshotPath: "user-1/b.webp" }),
        makeTrade({ id: "t-3", screenshotPath: "user-1/c.webp" }),
      ],
    });

    const res = await useTradeStore.getState().bulkDeleteTrades(["t-1", "t-2"]);
    expect(res).toEqual({ deletedCount: 2, skippedLockedCount: 0, errorCount: 0 });
    expect(useTradeStore.getState().trades.map((t) => t.id)).toEqual(["t-3"]);
    expect(mockState.events).toEqual([
      "delete:in:t-1,t-2",
      "storage:remove:user-1/a.webp,user-1/b.webp",
    ]);
  });

  it("bulkDeleteTrades does not remove screenshots or mutate state when DB delete fails", async () => {
    useTradeStore.setState({
      trades: [
        makeTrade({ id: "t-1", screenshotPath: "user-1/a.webp" }),
      ],
    });
    mockState.deleteError = () => ({ code: "500", message: "db failure" });

    const res = await useTradeStore.getState().bulkDeleteTrades(["t-1"]);
    expect(res).toEqual({ deletedCount: 0, skippedLockedCount: 0, errorCount: 1 });
    expect(useTradeStore.getState().trades.map((t) => t.id)).toEqual(["t-1"]);
    expect(mockState.storageRemoveCalls).toEqual([]);
  });

  it("bulkDeleteTrades skips Hard-Stop locked-day trades and only cleans screenshots for confirmed deleted rows", async () => {
    useTradeStore.setState({
      trades: [
        makeTrade({ id: "locked-today", pnl: -600, result: "Loss", date: TODAY_ISO, screenshotPath: "user-1/locked.webp" }),
        makeTrade({ id: "past-day", pnl: 100, result: "Win", date: PAST_ISO, screenshotPath: "user-1/past.webp" }),
      ],
    });

    const res = await useTradeStore.getState().bulkDeleteTrades(["locked-today", "past-day"]);
    expect(res).toEqual({ deletedCount: 1, skippedLockedCount: 1, errorCount: 0 });
    expect(useTradeStore.getState().trades.map((t) => t.id)).toEqual(["locked-today"]);
    expect(mockState.deleteCalls).toEqual([{ mode: "in", ids: ["past-day"] }]);
    expect(mockState.storageRemoveCalls).toEqual([["user-1/past.webp"]]);
  });

  it("bulkDeleteTrades falls back to row-by-row when server raises HARD_STOP (P0001)", async () => {
    // Disable client Hard Stop so we exercise the server-side trigger fallback
    useAccountStore.setState({
      accounts: [{ id: "acc-1", name: "Acc", type: "Personal", initialBalance: 10_000, rules: { trailingMaxDrawdown: 1000 } }],
    });
    useTradeStore.setState({
      trades: [
        makeTrade({ id: "srv-locked", screenshotPath: "user-1/srv-locked.webp" }),
        makeTrade({ id: "srv-ok", screenshotPath: "user-1/srv-ok.webp" }),
      ],
    });

    mockState.deleteError = (call) => {
      if (call.mode === "in" || call.ids[0] === "srv-locked") {
        return { code: "P0001", message: "HARD_STOP", hint: "HARD_STOP", details: "{}" };
      }
      return null;
    };

    const res = await useTradeStore.getState().bulkDeleteTrades(["srv-locked", "srv-ok"]);
    expect(res).toEqual({ deletedCount: 1, skippedLockedCount: 1, errorCount: 0 });
    expect(useTradeStore.getState().trades.map((t) => t.id)).toEqual(["srv-locked"]);
    expect(mockState.storageRemoveCalls).toEqual([["user-1/srv-ok.webp"]]);
  });
});
