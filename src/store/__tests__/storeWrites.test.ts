// Real stores against a recording Supabase stub: addAccount.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ calls: [] as unknown[][], row: {} as Record<string, unknown> }));

vi.mock("@/lib/supabase", () => {
  const builder = (table: string) => {
    const q: Record<string, unknown> = {};
    for (const op of ["insert", "upsert", "update", "select", "eq", "order"]) {
      q[op] = (...args: unknown[]) => {
        h.calls.push([table, op, ...args]);
        return q;
      };
    }
    q.single = async () => ({ data: h.row, error: null });
    q.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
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

const call = (table: string, op: string) => h.calls.find((c) => c[0] === table && c[1] === op)?.slice(2);

beforeEach(() => {
  h.calls.length = 0;
  h.row = {};
  useAuthStore.setState({ user: { id: "u1" } as never });
});

describe("store writes", () => {
  it("addAccount inserts for the signed-in user, selects and returns the new account", async () => {
    h.row = { id: "a2", name: "New", type: "Personal", initial_balance: 1000, rules: {} };
    useAccountStore.setState({ accounts: [], activeAccountId: null });
    const created = await useAccountStore.getState().addAccount({ name: "New", type: "Personal", initialBalance: 1000, rules: {} } as never);
    expect(call("accounts", "insert")![0]).toEqual([expect.objectContaining({ user_id: "u1", initial_balance: 1000 })]);
    expect(useAccountStore.getState().activeAccountId).toBe("a2");
    expect(created).toMatchObject({ id: "a2", name: "New", initialBalance: 1000 });
  });

  it("addAccount returns null when signed out", async () => {
    useAuthStore.setState({ user: null });
    const created = await useAccountStore.getState().addAccount({ name: "New", type: "Personal", initialBalance: 1000, rules: {} } as never);
    expect(created).toBeNull();
  });
});
