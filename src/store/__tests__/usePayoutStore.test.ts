import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  calls: [] as unknown[][],
  selectResult: { data: [] as unknown[] | null, error: null as unknown },
  insertResult: { data: null as unknown, error: null as unknown },
  deleteResult: { error: null as unknown },
}));

vi.mock("@/lib/supabase", () => {
  const builder = (table: string) => {
    let mode: "select" | "insert" | "delete" = "select";
    const q: Record<string, unknown> = {};
    for (const op of ["select", "insert", "delete", "eq", "order"]) {
      q[op] = (...args: unknown[]) => {
        if (op === "insert") mode = "insert";
        if (op === "delete") mode = "delete";
        h.calls.push([table, op, ...args]);
        return q;
      };
    }
    q.single = async () => h.insertResult;
    q.then = (resolve: (v: unknown) => void) => {
      if (mode === "delete") return resolve(h.deleteResult);
      return resolve(h.selectResult);
    };
    return q;
  };
  return {
    supabase: {
      from: builder,
      auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
    },
  };
});

import { useAuthStore } from "@/store/useAuthStore";
import { usePayoutStore, PayoutValidationError } from "@/store/usePayoutStore";

beforeEach(() => {
  h.calls.length = 0;
  h.selectResult = { data: [], error: null };
  h.insertResult = { data: null, error: null };
  h.deleteResult = { error: null };
  useAuthStore.setState({ user: { id: "user-1" } as never });
  usePayoutStore.setState({
    payouts: [],
    isLoading: false,
    schemaUnavailable: false,
    lastError: null,
  });
});

describe("usePayoutStore", () => {
  it("fetchPayouts maps rows and sorts newest first", async () => {
    h.selectResult = {
      data: [
        { id: "p1", account_id: "a1", amount: "1000", date: "2026-03-01T10:00:00Z", note: "First" },
        { id: "p2", account_id: "a1", amount: 1500.5, date: "2026-03-05T12:00:00Z", note: null },
      ],
      error: null,
    };

    await usePayoutStore.getState().fetchPayouts();

    const state = usePayoutStore.getState();
    expect(state.isLoading).toBe(false);
    expect(state.schemaUnavailable).toBe(false);
    expect(state.lastError).toBeNull();
    expect(state.payouts).toHaveLength(2);
    expect(state.payouts[0]).toMatchObject({ id: "p2", accountId: "a1", amount: 1500.5 });
    expect(state.payouts[1]).toMatchObject({ id: "p1", accountId: "a1", amount: 1000, note: "First" });
  });

  it("fetchPayouts degrades gracefully when patch 110 is not applied (missing table)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.selectResult = {
      data: null,
      error: { code: "PGRST205", message: "Could not find the table 'public.account_payouts' in the schema cache" },
    };

    await expect(usePayoutStore.getState().fetchPayouts()).resolves.toBeUndefined();

    const state = usePayoutStore.getState();
    expect(state.payouts).toEqual([]);
    expect(state.schemaUnavailable).toBe(true);
    expect(state.isLoading).toBe(false);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("addPayout validates amount > 0, valid accountId, and valid date before calling Supabase", async () => {
    await expect(
      usePayoutStore.getState().addPayout({ accountId: "a1", amount: 0 }),
    ).rejects.toBeInstanceOf(PayoutValidationError);

    await expect(
      usePayoutStore.getState().addPayout({ accountId: "a1", amount: -250 }),
    ).rejects.toBeInstanceOf(PayoutValidationError);

    await expect(
      usePayoutStore.getState().addPayout({ accountId: "a1", amount: Number.NaN }),
    ).rejects.toBeInstanceOf(PayoutValidationError);

    await expect(
      usePayoutStore.getState().addPayout({ accountId: "", amount: 500 }),
    ).rejects.toBeInstanceOf(PayoutValidationError);

    await expect(
      usePayoutStore.getState().addPayout({ accountId: "a1", amount: 500, date: "not-a-date" }),
    ).rejects.toBeInstanceOf(PayoutValidationError);

    expect(h.calls).toHaveLength(0);
  });

  it("addPayout inserts for the signed-in user and keeps payouts sorted descending", async () => {
    usePayoutStore.setState({
      payouts: [{ id: "p-old", accountId: "a1", amount: 500, date: "2026-03-01T10:00:00Z" }],
    });
    h.insertResult = {
      data: {
        id: "p-new",
        account_id: "a1",
        amount: 1200,
        date: "2026-03-04T15:00:00Z",
        note: "Weekly withdrawal",
        created_at: "2026-03-04T15:00:01Z",
      },
      error: null,
    };

    const created = await usePayoutStore.getState().addPayout({
      accountId: "a1",
      amount: 1200,
      date: "2026-03-04T15:00:00Z",
      note: "Weekly withdrawal",
    });

    expect(created).toMatchObject({ id: "p-new", accountId: "a1", amount: 1200, note: "Weekly withdrawal" });
    const insertCall = h.calls.find((c) => c[0] === "account_payouts" && c[1] === "insert");
    expect(insertCall?.[2]).toEqual([
      expect.objectContaining({
        user_id: "user-1",
        account_id: "a1",
        amount: 1200,
        note: "Weekly withdrawal",
      }),
    ]);
    expect(usePayoutStore.getState().payouts.map((p) => p.id)).toEqual(["p-new", "p-old"]);
  });

  it("deletePayout removes the payout from DB and local state", async () => {
    usePayoutStore.setState({
      payouts: [
        { id: "p1", accountId: "a1", amount: 500, date: "2026-03-01T10:00:00Z" },
        { id: "p2", accountId: "a1", amount: 800, date: "2026-03-02T10:00:00Z" },
      ],
    });

    await usePayoutStore.getState().deletePayout("p1");

    expect(usePayoutStore.getState().payouts.map((p) => p.id)).toEqual(["p2"]);
    expect(h.calls.some((c) => c[0] === "account_payouts" && c[1] === "delete")).toBe(true);
  });

  it("resets payouts when user signs out", () => {
    usePayoutStore.setState({
      payouts: [{ id: "p1", accountId: "a1", amount: 500, date: "2026-03-01T10:00:00Z" }],
      schemaUnavailable: true,
      lastError: "err",
      allPayoutsLoaded: true,
    });
    useAuthStore.setState({ user: null });
    const state = usePayoutStore.getState();
    expect(state.payouts).toEqual([]);
    expect(state.schemaUnavailable).toBe(false);
    expect(state.lastError).toBeNull();
    expect(state.allPayoutsLoaded).toBe(false);
  });

  it("fetchAllPayouts fetches portfolio-wide payouts across all accounts without account_id filter", async () => {
    h.selectResult = {
      data: [
        { id: "p1", account_id: "a1", amount: 1000, date: "2026-03-01T10:00:00Z" },
        { id: "p2", account_id: "a2", amount: 750, date: "2026-03-05T10:00:00Z" },
      ],
      error: null,
    };

    await usePayoutStore.getState().fetchAllPayouts();

    const state = usePayoutStore.getState();
    expect(state.allPayoutsLoaded).toBe(true);
    expect(state.payouts).toHaveLength(2);
    expect(state.payouts.map((p) => p.accountId)).toEqual(["a2", "a1"]);
    // Must not filter by a single account_id
    expect(h.calls.some((c) => c[0] === "account_payouts" && c[1] === "eq")).toBe(false);
  });

  it("fetchPayouts(accountId) preserves existing payouts from other accounts", async () => {
    usePayoutStore.setState({
      payouts: [{ id: "p-other", accountId: "a2", amount: 900, date: "2026-03-01T10:00:00Z" }],
    });
    h.selectResult = {
      data: [{ id: "p-a1", account_id: "a1", amount: 400, date: "2026-03-04T10:00:00Z" }],
      error: null,
    };

    await usePayoutStore.getState().fetchPayouts("a1");

    const state = usePayoutStore.getState();
    expect(state.payouts.map((p) => p.id)).toEqual(["p-a1", "p-other"]);
    expect(h.calls.some((c) => c[0] === "account_payouts" && c[1] === "eq" && c[2] === "account_id" && c[3] === "a1")).toBe(true);
  });
});
