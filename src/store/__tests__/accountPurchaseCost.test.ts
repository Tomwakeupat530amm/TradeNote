import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  calls: [] as unknown[][],
  selectResult: { data: [] as unknown[] | null, error: null as unknown },
  insertQueue: [] as Array<{ data: unknown; error: unknown }>,
  updateQueue: [] as Array<{ error: unknown }>,
}));

vi.mock("@/lib/supabase", () => {
  const builder = (table: string) => {
    let mode: "select" | "insert" | "update" = "select";
    const q: Record<string, unknown> = {};
    for (const op of ["select", "insert", "update", "eq", "order"]) {
      q[op] = (...args: unknown[]) => {
        if (op === "insert") mode = "insert";
        if (op === "update") mode = "update";
        h.calls.push([table, op, ...args]);
        return q;
      };
    }
    q.single = async () => h.insertQueue.shift() ?? { data: null, error: null };
    q.then = (resolve: (v: unknown) => void) => {
      if (mode === "update") {
        return resolve(h.updateQueue.shift() ?? { error: null });
      }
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
import { useAccountStore } from "@/store/useAccountStore";

beforeEach(() => {
  h.calls.length = 0;
  h.selectResult = { data: [], error: null };
  h.insertQueue.length = 0;
  h.updateQueue.length = 0;
  useAuthStore.setState({ user: { id: "user-1" } as never });
  useAccountStore.setState({ accounts: [], activeAccountId: null, isLoading: false });
});

describe("useAccountStore purchaseCost (patch 113)", () => {
  it("fetchAccounts maps purchase_cost cleanly and defaults missing/null to 0", async () => {
    h.selectResult = {
      data: [
        { id: "a1", name: "Topstep", type: "Topstep - Funded", initial_balance: 50000, purchase_cost: "149.50", rules: { trailingMaxDrawdown: 2000 } },
        { id: "a2", name: "Legacy", type: "FTMO - Challenge", initial_balance: 100000, rules: { trailingMaxDrawdown: 10000 } },
        { id: "a3", name: "NullCost", type: "Personal - Personal", initial_balance: 5000, purchase_cost: null, rules: { trailingMaxDrawdown: 500 } },
      ],
      error: null,
    };

    await useAccountStore.getState().fetchAccounts();

    const accounts = useAccountStore.getState().accounts;
    expect(accounts).toHaveLength(3);
    expect(accounts[0].purchaseCost).toBe(149.5);
    expect(accounts[1].purchaseCost).toBe(0);
    expect(accounts[2].purchaseCost).toBe(0);
  });

  it("addAccount persists purchase_cost and updates store state", async () => {
    h.insertQueue.push({
      data: {
        id: "a-new",
        name: "Vest 50K",
        type: "Vest - Challenge",
        initial_balance: 50000,
        purchase_cost: 299,
        rules: { trailingMaxDrawdown: 2000 },
      },
      error: null,
    });

    await useAccountStore.getState().addAccount({
      name: "Vest 50K",
      type: "Vest - Challenge",
      initialBalance: 50000,
      purchaseCost: 299,
      rules: { trailingMaxDrawdown: 2000 },
    });

    const insertCall = h.calls.find((c) => c[0] === "accounts" && c[1] === "insert");
    expect(insertCall?.[2]).toEqual([
      expect.objectContaining({
        user_id: "user-1",
        purchase_cost: 299,
      }),
    ]);
    expect(useAccountStore.getState().accounts[0].purchaseCost).toBe(299);
  });

  it("addAccount falls back cleanly without purchase_cost when patch 113 is not applied yet", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.insertQueue.push(
      {
        data: null,
        error: { code: "PGRST204", message: "Could not find the 'purchase_cost' column of 'accounts' in the schema cache" },
      },
      {
        data: {
          id: "a-fallback",
          name: "Vest 50K",
          type: "Vest - Challenge",
          initial_balance: 50000,
          rules: { trailingMaxDrawdown: 2000 },
        },
        error: null,
      },
    );

    await useAccountStore.getState().addAccount({
      name: "Vest 50K",
      type: "Vest - Challenge",
      initialBalance: 50000,
      purchaseCost: 199,
      rules: { trailingMaxDrawdown: 2000 },
    });

    const inserts = h.calls.filter((c) => c[0] === "accounts" && c[1] === "insert");
    expect(inserts).toHaveLength(2);
    expect((inserts[0][2] as Record<string, unknown>[])[0]).toHaveProperty("purchase_cost", 199);
    expect((inserts[1][2] as Record<string, unknown>[])[0]).not.toHaveProperty("purchase_cost");
    expect(useAccountStore.getState().accounts[0]).toMatchObject({ id: "a-fallback", purchaseCost: 0 });
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("updateAccount persists purchase_cost and falls back cleanly on missing column (42703)", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    useAccountStore.setState({
      accounts: [
        {
          id: "a1",
          name: "Topstep",
          type: "Topstep - Challenge",
          initialBalance: 50000,
          purchaseCost: 0,
          rules: { trailingMaxDrawdown: 2000 },
        },
      ],
      activeAccountId: "a1",
    });

    h.updateQueue.push(
      { error: { code: "42703", message: 'column "purchase_cost" of relation "accounts" does not exist' } },
      { error: null },
    );

    await useAccountStore.getState().updateAccount("a1", {
      name: "Topstep Renamed",
      purchaseCost: 249,
    });

    const updates = h.calls.filter((c) => c[0] === "accounts" && c[1] === "update");
    expect(updates).toHaveLength(2);
    expect(updates[0][2]).toHaveProperty("purchase_cost", 249);
    expect(updates[1][2]).not.toHaveProperty("purchase_cost");
    expect(useAccountStore.getState().accounts[0].name).toBe("Topstep Renamed");
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});
