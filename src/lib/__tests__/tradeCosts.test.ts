import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  computeNetPnlFromCosts,
  buildNewTrade,
  buildTradeUpdate,
  toDateTimeInput,
  type TradeFormValues,
  type TradeEditValues,
} from "@/lib/tradeForm";
import type { Trade } from "@/store/useTradeStore";

const NOW = new Date("2026-12-16T10:00:00.000Z");

const baseForm = (o: Partial<TradeFormValues> = {}): TradeFormValues => ({
  asset: "BTC-PERP",
  lotSize: "1",
  pnl: "100",
  pnlSign: "+",
  riskAmount: "50",
  ...o,
});

const ORIGINAL_TRADE: Trade = {
  id: "t-1",
  accountId: "acc-1",
  asset: "BTC-PERP",
  lotSize: 1,
  pnl: 95,
  result: "Win",
  setup: "Unrated",
  confluences: [],
  emotion: "Calm",
  mistake: "None",
  notes: "note",
  date: "2026-12-16T08:00:00.000Z",
  riskAmount: 50,
  rMultiple: 1.9,
  riskIsEstimated: false,
  session: "London",
  side: "Long",
  grossPnl: 100,
  fee: 4,
  funding: -1,
};

const baseEdit = (o: Partial<TradeEditValues> = {}): TradeEditValues => ({
  asset: "BTC-PERP",
  lotSize: "1",
  pnl: "95",
  pnlSign: "+",
  riskAmount: "50",
  date: toDateTimeInput(ORIGINAL_TRADE.date),
  session: "London",
  setup: "Unrated",
  confluences: [],
  emotion: "Calm",
  mistake: "None",
  notes: "note",
  ...o,
});

describe("computeNetPnlFromCosts", () => {
  it("computes grossPnl - fee + funding with signed funding", () => {
    expect(computeNetPnlFromCosts(200, 5.5, -2.5)).toBe(192);
    expect(computeNetPnlFromCosts(200, 5.5, 3.25)).toBe(197.75);
    expect(computeNetPnlFromCosts(-100, 4, -1)).toBe(-105);
  });

  it("avoids floating point dust and normalizes -0 to 0", () => {
    expect(computeNetPnlFromCosts(0.3, 0.1, -0.2)).toBe(0);
    expect(Object.is(computeNetPnlFromCosts(0, 0, 0), 0)).toBe(true);
    expect(Object.is(computeNetPnlFromCosts(-0, 0, 0), 0)).toBe(true);
    expect(computeNetPnlFromCosts(100, 0.1, -0.2)).toBe(99.7);
  });
});

describe("tradeForm side & cost breakdown", () => {
  it("derives Net PnL and result from Gross/Fee/Funding when grossPnl is entered", () => {
    const res = buildNewTrade(
      baseForm({
        pnl: "0",
        pnlSign: "+",
        side: "Short",
        grossPnl: "120",
        fee: "6.5",
        funding: "-3.5",
      }),
      "acc-1",
      NOW,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value).toMatchObject({
      side: "Short",
      grossPnl: 120,
      fee: 6.5,
      funding: -3.5,
      pnl: 110,
      result: "Win",
    });
  });

  it("treats blank fee/funding as 0 when grossPnl is given, and derives Loss if costs push net negative", () => {
    const res = buildNewTrade(
      baseForm({
        grossPnl: "3",
        fee: "5",
        funding: "",
      }),
      "acc-1",
      NOW,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value).toMatchObject({
      grossPnl: 3,
      fee: 5,
      funding: 0,
      pnl: -2,
      result: "Loss",
    });
  });

  it("uses manual Net PnL when grossPnl is blank (leaves breakdown omitted)", () => {
    const res = buildNewTrade(
      baseForm({
        pnl: "250",
        pnlSign: "-",
        side: "Long",
        grossPnl: "",
        fee: "9",
        funding: "-2",
      }),
      "acc-1",
      NOW,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.pnl).toBe(-250);
    expect(res.value.side).toBe("Long");
    expect(res.value).not.toHaveProperty("grossPnl");
    expect(res.value).not.toHaveProperty("fee");
    expect(res.value).not.toHaveProperty("funding");
  });

  it("rejects negative fee or non-finite gross/fee/funding with INVALID_COSTS", () => {
    expect(buildNewTrade(baseForm({ grossPnl: "100", fee: "-2" }), "acc-1", NOW)).toEqual({
      ok: false,
      error: "INVALID_COSTS",
    });
    expect(buildNewTrade(baseForm({ grossPnl: "abc" }), "acc-1", NOW)).toEqual({
      ok: false,
      error: "INVALID_COSTS",
    });
    expect(buildNewTrade(baseForm({ grossPnl: "100", funding: "Infinity" }), "acc-1", NOW)).toEqual({
      ok: false,
      error: "INVALID_COSTS",
    });
  });

  it("clears grossPnl/fee/funding on edit when user switches back to manual Net PnL", () => {
    const res = buildTradeUpdate(
      baseEdit({
        pnl: "80",
        pnlSign: "+",
        side: null,
        grossPnl: "",
        fee: "",
        funding: "",
      }),
      ORIGINAL_TRADE,
      false,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value).toMatchObject({
      pnl: 80,
      side: null,
      grossPnl: null,
      fee: 0,
      funding: 0,
    });
  });

  it("ignores side/gross/fee/funding edits on a Hard Stop locked day", () => {
    const res = buildTradeUpdate(
      baseEdit({
        side: "Short",
        grossPnl: "bad",
        fee: "-5",
        notes: "updated note on locked day",
      }),
      ORIGINAL_TRADE,
      true,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value).toEqual({
      setup: "Unrated",
      confluences: [],
      emotion: "Calm",
      mistake: "None",
      notes: "updated note on locked day",
    });
  });
});

// Store fallback & mapping tests
const storeMock = vi.hoisted(() => ({
  insertCalls: [] as Record<string, unknown>[],
  insertResponses: [] as { data: unknown; error: unknown }[],
  selectRows: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/supabase", () => {
  const from = () => {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = () => q;
    q.or = () => q;
    q.order = () => q;
    q.limit = () => Promise.resolve({ data: storeMock.selectRows.splice(0), error: null });
    q.insert = (rows: Record<string, unknown>[]) => {
      storeMock.insertCalls.push(rows[0]);
      return {
        select: () => ({
          single: async () => storeMock.insertResponses.shift() ?? { data: { id: "new-1", ...rows[0] }, error: null },
        }),
      };
    };
    return q;
  };
  return {
    supabase: {
      from,
      auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
      storage: { from: () => ({ upload: async () => ({}), remove: async () => ({}) }) },
    },
  };
});

describe("useTradeStore patch 111 mapping & fallback", () => {
  beforeEach(() => {
    storeMock.insertCalls = [];
    storeMock.insertResponses = [];
    storeMock.selectRows = [];
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("reads legacy rows without side/gross_pnl/fee/funding cleanly as null/0", async () => {
    const { useAuthStore } = await import("@/store/useAuthStore");
    const { useTradeStore } = await import("@/store/useTradeStore");
    useAuthStore.setState({ user: { id: "u-1" } as never });
    storeMock.selectRows = [
      {
        id: "old-1",
        account_id: "acc-1",
        asset: "MNQ",
        lot_size: 1,
        pnl: 150,
        result: "Win",
        setup: "Unrated",
        confluences: [],
        emotion: "Calm",
        mistake: "None",
        notes: "",
        date: "2026-10-01T10:00:00Z",
        risk_amount: 100,
        r_multiple: 1.5,
        risk_is_estimated: false,
      },
    ];
    await useTradeStore.getState().fetchTrades("acc-1");
    const trade = useTradeStore.getState().trades[0];
    expect(trade).toMatchObject({
      id: "old-1",
      side: null,
      grossPnl: null,
      fee: 0,
      funding: 0,
    });
  });

  it("retries insert without patch-111 columns if DB has not applied patch 111 yet", async () => {
    const { useAuthStore } = await import("@/store/useAuthStore");
    const { useAccountStore } = await import("@/store/useAccountStore");
    const { useTradeStore } = await import("@/store/useTradeStore");
    useAuthStore.setState({ user: { id: "u-1" } as never });
    useAccountStore.setState({
      accounts: [{ id: "acc-1", name: "Vest", type: "Vest - Challenge", initialBalance: 25000, rules: { trailingMaxDrawdown: 2000 } }],
      activeAccountId: "acc-1",
    });

    storeMock.insertResponses = [
      { data: null, error: { code: "PGRST204", message: "Could not find the 'gross_pnl' column of 'trades' in the schema cache" } },
      {
        data: {
          id: "fb-1",
          account_id: "acc-1",
          asset: "BTC-PERP",
          lot_size: 1,
          pnl: 95,
          result: "Win",
          setup: "Unrated",
          confluences: [],
          emotion: "Calm",
          mistake: "None",
          notes: "",
          date: "2026-12-16T10:00:00Z",
          risk_amount: 50,
          r_multiple: 1.9,
          risk_is_estimated: false,
        },
        error: null,
      },
    ];

    await useTradeStore.getState().addTrade({
      accountId: "acc-1",
      asset: "BTC-PERP",
      lotSize: 1,
      pnl: 95,
      result: "Win",
      setup: "Unrated",
      confluences: [],
      emotion: "Calm",
      mistake: "None",
      notes: "",
      side: "Long",
      grossPnl: 100,
      fee: 4,
      funding: -1,
    });

    expect(storeMock.insertCalls).toHaveLength(2);
    expect(storeMock.insertCalls[0]).toMatchObject({ side: "Long", gross_pnl: 100, fee: 4, funding: -1 });
    expect(storeMock.insertCalls[1]).not.toHaveProperty("side");
    expect(storeMock.insertCalls[1]).not.toHaveProperty("gross_pnl");
    expect(storeMock.insertCalls[1]).not.toHaveProperty("fee");
    expect(storeMock.insertCalls[1]).not.toHaveProperty("funding");
    expect(useTradeStore.getState().trades[0]).toMatchObject({ id: "fb-1", pnl: 95, side: null, grossPnl: null, fee: 0, funding: 0 });
  });
});
