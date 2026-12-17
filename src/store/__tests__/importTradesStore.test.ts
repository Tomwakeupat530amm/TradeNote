import { describe, it, expect, beforeEach, vi } from "vitest";
import { memoryStorage, type DbError } from "./storeTestHarness";

Object.defineProperty(globalThis, "localStorage", { value: memoryStorage(), configurable: true });

interface MockRow extends Record<string, unknown> {
  id: string;
}

const mockState = {
  insertedChunks: [] as Record<string, unknown>[][],
  existingExternalIds: [] as string[],
  nextId: 1,
  chunkError: null as ((rows: Record<string, unknown>[], callIdx: number) => DbError | null) | null,
  insertCallCount: 0,
};

const mockClient = {
  from: vi.fn((table: string) => {
    if (table !== "trades") {
      throw new Error(`unexpected table in importTradesStore test: ${table}`);
    }
    return {
      select: (columns = "*") => {
        let eqAccount: string | null = null;
        let inCol = "";
        let inVals: unknown[] = [];
        const chain = {
          eq: (col: string, val: unknown) => {
            if (col === "account_id") eqAccount = String(val);
            return chain;
          },
          in: (col: string, vals: unknown[]) => {
            inCol = col;
            inVals = vals;
            return chain;
          },
          gte: () => chain,
          lte: () => chain,
          limit: async () => {
            if (columns === "external_id" && inCol === "external_id") {
              const matched = mockState.existingExternalIds
                .filter((id) => inVals.includes(id))
                .map((id) => ({ external_id: id }));
              return { data: matched, error: null };
            }
            // Hard stop remote window select fallback
            return { data: [], error: null, account: eqAccount };
          },
        };
        return chain;
      },
      insert: (rows: Record<string, unknown>[]) => {
        mockState.insertCallCount += 1;
        const callIdx = mockState.insertCallCount;
        mockState.insertedChunks.push(rows);
        return {
          select: async () => {
            const err = mockState.chunkError ? mockState.chunkError(rows, callIdx) : null;
            if (err) return { data: null, error: err };
            const created: MockRow[] = rows.map((r) => ({
              ...r,
              id: `tr-${mockState.nextId++}`,
            }));
            return { data: created, error: null };
          },
        };
      },
    };
  }),
};

vi.mock("@/lib/supabase", () => ({ supabase: mockClient }));

const { useAuthStore } = await import("@/store/useAuthStore");
const { useAccountStore } = await import("@/store/useAccountStore");
const { usePreferenceStore } = await import("@/store/usePreferenceStore");
const { useTradeStore, IMPORT_CHUNK_SIZE } = await import("@/store/useTradeStore");
import type { NewTradeInput, Trade } from "@/store/useTradeStore";

function makeInput(overrides: Partial<NewTradeInput> = {}): NewTradeInput {
  return {
    accountId: "acc-1",
    asset: "MNQ",
    lotSize: 1,
    pnl: 120,
    result: "Win",
    setup: "CSV Import",
    confluences: [],
    emotion: "Calm",
    mistake: "None",
    notes: "",
    date: "2026-10-10T14:00:00.000Z",
    riskAmount: null,
    side: "Long",
    grossPnl: 125,
    fee: 5,
    funding: 0,
    externalId: "ext-1",
    ...overrides,
  };
}

function makeExistingTrade(overrides: Partial<Trade> = {}): Trade {
  return {
    id: "existing-1",
    accountId: "acc-1",
    asset: "MNQ",
    lotSize: 1,
    pnl: 100,
    result: "Win",
    setup: "CSV Import",
    confluences: [],
    emotion: "Calm",
    mistake: "None",
    notes: "",
    date: "2026-10-09T14:00:00.000Z",
    riskAmount: null,
    rMultiple: null,
    riskIsEstimated: false,
    side: "Long",
    grossPnl: 105,
    fee: 5,
    funding: 0,
    externalId: "ext-existing",
    ...overrides,
  };
}

describe("useTradeStore.importTrades", () => {
  beforeEach(() => {
    mockState.insertedChunks = [];
    mockState.existingExternalIds = [];
    mockState.nextId = 1;
    mockState.chunkError = null;
    mockState.insertCallCount = 0;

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
          initialBalance: 50000,
          rules: {
            trailingMaxDrawdown: 2000,
            enableHardStop: true,
            maxDailyLoss: 500,
            maxDailyLossType: "$",
          },
        },
        {
          id: "acc-2",
          name: "Vest Perps",
          type: "Personal",
          initialBalance: 10000,
          rules: { trailingMaxDrawdown: 1500 },
        },
      ],
    });
    useTradeStore.setState({
      trades: [],
      isLoading: false,
      isLoadingMore: false,
      loadError: null,
      isFullyLoaded: true,
      loadedAccountId: "acc-1",
    });
  });

  it("inserts trades with null riskAmount (Unrated), maps externalId/side/costs, and updates store", async () => {
    const res = await useTradeStore.getState().importTrades("acc-1", [
      makeInput({ externalId: "ts-1", pnl: 150, grossPnl: 155, fee: 5, date: "2026-10-10T10:00:00.000Z" }),
      makeInput({ externalId: "ts-2", pnl: -80, result: "Loss", riskAmount: 100, date: "2026-10-11T10:00:00.000Z" }),
    ]);

    expect(res).toEqual({
      insertedCount: 2,
      skippedDuplicateCount: 0,
      skippedLockedCount: 0,
      errorCount: 0,
    });
    const trades = useTradeStore.getState().trades;
    expect(trades).toHaveLength(2);
    // Sorted date desc
    expect(trades[0].externalId).toBe("ts-2");
    expect(trades[0].riskAmount).toBe(100);
    expect(trades[0].rMultiple).toBe(-0.8);
    expect(trades[0].riskIsEstimated).toBe(false);

    expect(trades[1].externalId).toBe("ts-1");
    expect(trades[1].riskAmount).toBeNull();
    expect(trades[1].rMultiple).toBeNull();
    expect(trades[1].fee).toBe(5);
    expect(trades[1].grossPnl).toBe(155);
  });

  it("skips duplicate externalIds in the same account and inside the incoming batch, but allows same externalId in another account", async () => {
    useTradeStore.setState({
      trades: [makeExistingTrade({ accountId: "acc-1", externalId: "dup-1" })],
      isFullyLoaded: true,
      loadedAccountId: "acc-1",
    });

    const resAcc1 = await useTradeStore.getState().importTrades("acc-1", [
      makeInput({ externalId: "dup-1" }), // already in acc-1
      makeInput({ externalId: "new-1" }), // new
      makeInput({ externalId: "new-1" }), // duplicate within same CSV batch
    ]);

    expect(resAcc1).toEqual({
      insertedCount: 1,
      skippedDuplicateCount: 2,
      skippedLockedCount: 0,
      errorCount: 0,
    });

    // Importing the same externalId into acc-2 must succeed
    useAccountStore.setState({ activeAccountId: "acc-2" });
    useTradeStore.setState({ isFullyLoaded: true, loadedAccountId: "acc-2" });
    const resAcc2 = await useTradeStore.getState().importTrades("acc-2", [
      makeInput({ accountId: "acc-2", externalId: "dup-1" }),
    ]);
    expect(resAcc2.insertedCount).toBe(1);
    expect(resAcc2.skippedDuplicateCount).toBe(0);
  });

  it("checks remote existing external_ids when account history is not fully loaded", async () => {
    useTradeStore.setState({ isFullyLoaded: false, loadedAccountId: null, trades: [] });
    mockState.existingExternalIds = ["remote-dup-1"];

    const res = await useTradeStore.getState().importTrades("acc-1", [
      makeInput({ externalId: "remote-dup-1" }),
      makeInput({ externalId: "remote-new-2" }),
    ]);

    expect(res).toEqual({
      insertedCount: 1,
      skippedDuplicateCount: 1,
      skippedLockedCount: 0,
      errorCount: 0,
    });
  });

  it("skips today's trades when Hard Stop is locked while still importing past-day trades", async () => {
    const todayIso = new Date().toISOString();
    const pastIso = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();

    // Seed an existing -$600 loss today (limit is $500 -> today is LOCKED)
    useTradeStore.setState({
      trades: [
        makeExistingTrade({
          id: "loss-today",
          accountId: "acc-1",
          pnl: -600,
          result: "Loss",
          date: todayIso,
          externalId: "loss-today-ext",
        }),
      ],
      isFullyLoaded: true,
      loadedAccountId: "acc-1",
    });

    const res = await useTradeStore.getState().importTrades("acc-1", [
      makeInput({ externalId: "today-blocked", pnl: 50, date: todayIso }),
      makeInput({ externalId: "past-allowed", pnl: 200, date: pastIso }),
    ]);

    expect(res).toEqual({
      insertedCount: 1,
      skippedDuplicateCount: 0,
      skippedLockedCount: 1,
      errorCount: 0,
    });
    expect(useTradeStore.getState().trades.some((t) => t.externalId === "past-allowed")).toBe(true);
    expect(useTradeStore.getState().trades.some((t) => t.externalId === "today-blocked")).toBe(false);
  });

  it("chunks large imports into batches of IMPORT_CHUNK_SIZE (200)", async () => {
    const items = Array.from({ length: 450 }, (_, idx) =>
      makeInput({
        externalId: `bulk-${idx}`,
        date: `2026-09-01T00:${String(Math.floor(idx / 60)).padStart(2, "0")}:${String(idx % 60).padStart(2, "0")}.000Z`,
      }),
    );

    const res = await useTradeStore.getState().importTrades("acc-1", items);

    expect(IMPORT_CHUNK_SIZE).toBe(200);
    expect(res.insertedCount).toBe(450);
    expect(mockState.insertedChunks.map((c) => c.length)).toEqual([200, 200, 50]);
  });

  it("falls back to row-by-row on unique violation (23505) and server HARD_STOP (P0001)", async () => {
    // Disable client Hard Stop so we exercise the server fallback path
    useAccountStore.setState({
      accounts: [
        { id: "acc-1", name: "Topstep", type: "Evaluation", initialBalance: 50000, rules: { trailingMaxDrawdown: 2000 } },
      ],
    });

    mockState.chunkError = (rows) => {
      if (rows.length > 1) {
        return { code: "23505", message: "duplicate key value violates unique constraint" };
      }
      const ext = rows[0]?.external_id;
      if (ext === "dup-row") return { code: "23505", message: "duplicate" };
      if (ext === "locked-row") return { code: "P0001", message: "hard stop", hint: "HARD_STOP", details: "{}" };
      return null;
    };

    const res = await useTradeStore.getState().importTrades("acc-1", [
      makeInput({ externalId: "dup-row" }),
      makeInput({ externalId: "locked-row" }),
      makeInput({ externalId: "good-row" }),
    ]);

    expect(res).toEqual({
      insertedCount: 1,
      skippedDuplicateCount: 1,
      skippedLockedCount: 1,
      errorCount: 0,
    });
  });

  it("retries without external_id if DB has not applied patch 112 yet", async () => {
    mockState.chunkError = (rows) => {
      if (rows.some((r) => "external_id" in r)) {
        return { code: "42703", message: 'column "external_id" of relation "trades" does not exist' };
      }
      return null;
    };

    const res = await useTradeStore.getState().importTrades("acc-1", [
      makeInput({ externalId: "pre-112-id" }),
    ]);

    expect(res.insertedCount).toBe(1);
    expect(res.errorCount).toBe(0);
    expect(mockState.insertedChunks).toHaveLength(2);
    expect("external_id" in mockState.insertedChunks[1][0]).toBe(false);
  });

  it("preserves 6-decimal precision for Better Vest trades without rounding to 2 decimals", async () => {
    const res = await useTradeStore.getState().importTrades("acc-1", [
      makeInput({
        asset: "NAS100-PERP",
        lotSize: 0.5,
        pnl: -6.615663,
        result: "Loss",
        grossPnl: -6,
        fee: 0.656794,
        funding: 0.041131,
        riskAmount: 6.125,
        externalId: "better_vest:bv-prec-1",
      }),
    ]);

    expect(res.insertedCount).toBe(1);
    expect(mockState.insertedChunks[0][0]).toMatchObject({
      pnl: -6.615663,
      gross_pnl: -6,
      fee: 0.656794,
      funding: 0.041131,
      risk_amount: 6.125,
      external_id: "better_vest:bv-prec-1",
    });
    const stored = useTradeStore.getState().trades.find((t) => t.externalId === "better_vest:bv-prec-1");
    expect(stored).toMatchObject({
      pnl: -6.615663,
      grossPnl: -6,
      fee: 0.656794,
      funding: 0.041131,
      riskAmount: 6.125,
    });
  });
});
