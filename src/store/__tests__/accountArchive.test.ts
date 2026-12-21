import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { memoryStorage } from "./storeTestHarness";
import { isAccountConfigChangeRelevant } from "@/lib/hardStop";

const h = vi.hoisted(() => ({
  selectResult: { data: [] as unknown[] | null, error: null as unknown },
  deleteResult: { error: null as unknown },
}));

vi.mock("@/lib/supabase", () => {
  const builder = (table: string) => {
    let mode: "select" | "delete" | "update" = "select";
    const q: Record<string, unknown> = {};
    for (const op of ["select", "update", "delete", "eq", "or", "order", "limit"]) {
      q[op] = () => {
        if (op === "delete") mode = "delete";
        if (op === "update") mode = "update";
        return q;
      };
    }
    q.then = (resolve: (v: unknown) => void) => {
      if (mode === "delete") return resolve(h.deleteResult);
      if (mode === "update") return resolve({ error: null });
      if (table === "trades") return resolve({ data: [], error: null });
      return resolve(h.selectResult);
    };
    return q;
  };
  return {
    supabase: {
      from: builder,
      storage: { from: () => ({ remove: async () => ({ error: null }) }) },
      auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
    },
  };
});

import { useAuthStore } from "@/store/useAuthStore";
import {
  useAccountStore,
  isAccountArchived,
  getActiveAccounts,
  resolvePreferredActiveAccountId,
  type Account,
} from "@/store/useAccountStore";

const storage = memoryStorage();

beforeEach(() => {
  vi.stubGlobal("window", { localStorage: storage });
  vi.stubGlobal("localStorage", storage);
  storage.clear();
  h.selectResult = { data: [], error: null };
  h.deleteResult = { error: null };
  useAuthStore.setState({ user: { id: "user-1" } as never });
  useAccountStore.setState({ accounts: [], activeAccountId: null, isLoading: false });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const ACTIVE_1: Account = {
  id: "acc-active-1",
  name: "Vest $5K",
  type: "Vest - Challenge",
  initialBalance: 5000,
  rules: { trailingMaxDrawdown: 500 },
};

const ACTIVE_2: Account = {
  id: "acc-active-2",
  name: "Topstep $50K",
  type: "Topstep - Funded",
  initialBalance: 50000,
  rules: { trailingMaxDrawdown: 2000, archived: false },
};

const ARCHIVED_1: Account = {
  id: "acc-archived-1",
  name: "Blown Eval",
  type: "Apex - Challenge",
  initialBalance: 50000,
  rules: { trailingMaxDrawdown: 2500, archived: true },
};

describe("account archive helpers & store resolution", () => {
  it("identifies archived accounts and filters active accounts", () => {
    expect(isAccountArchived(ACTIVE_1)).toBe(false);
    expect(isAccountArchived(ACTIVE_2)).toBe(false);
    expect(isAccountArchived(ARCHIVED_1)).toBe(true);
    expect(isAccountArchived(null)).toBe(false);

    expect(getActiveAccounts([ARCHIVED_1, ACTIVE_1, ACTIVE_2]).map((a) => a.id)).toEqual([
      "acc-active-1",
      "acc-active-2",
    ]);
  });

  it("resolvePreferredActiveAccountId prefers non-archived accounts and keeps explicit non-archived selection", () => {
    // Initial load (no saved id): picks first non-archived even when archived is first
    expect(resolvePreferredActiveAccountId([ARCHIVED_1, ACTIVE_1, ACTIVE_2], null)).toBe("acc-active-1");

    // Saved id is non-archived: keep user's selection
    expect(resolvePreferredActiveAccountId([ARCHIVED_1, ACTIVE_1, ACTIVE_2], "acc-active-2")).toBe("acc-active-2");

    // Saved id is archived while non-archived accounts exist: switch to first non-archived
    expect(resolvePreferredActiveAccountId([ARCHIVED_1, ACTIVE_1, ACTIVE_2], "acc-archived-1")).toBe("acc-active-1");

    // Saved id no longer exists: pick first non-archived
    expect(resolvePreferredActiveAccountId([ARCHIVED_1, ACTIVE_2], "deleted-id")).toBe("acc-active-2");

    // ALL accounts archived: keep saved id or fallback to first archived
    const archived2: Account = { ...ARCHIVED_1, id: "acc-archived-2" };
    expect(resolvePreferredActiveAccountId([ARCHIVED_1, archived2], "acc-archived-2")).toBe("acc-archived-2");
    expect(resolvePreferredActiveAccountId([ARCHIVED_1, archived2], null)).toBe("acc-archived-1");
    expect(resolvePreferredActiveAccountId([], null)).toBeNull();
  });

  it("fetchAccounts prefers non-archived account when saved activeAccountId is archived", async () => {
    storage.setItem("tradeNoteActiveAccount", "acc-archived-1");
    h.selectResult = {
      data: [
        {
          id: "acc-archived-1",
          name: "Blown Eval",
          type: "Apex - Challenge",
          initial_balance: 50000,
          purchase_cost: 80,
          rules: { trailingMaxDrawdown: 2500, archived: true },
        },
        {
          id: "acc-active-1",
          name: "Vest $5K",
          type: "Vest - Challenge",
          initial_balance: 5000,
          purchase_cost: 49,
          rules: { trailingMaxDrawdown: 500 },
        },
      ],
      error: null,
    };

    await useAccountStore.getState().fetchAccounts();

    expect(useAccountStore.getState().activeAccountId).toBe("acc-active-1");
    expect(storage.getItem("tradeNoteActiveAccount")).toBe("acc-active-1");
  });

  it("deleteAccount selects first non-archived remaining account when active account is deleted", async () => {
    useAccountStore.setState({
      accounts: [ARCHIVED_1, ACTIVE_1, ACTIVE_2],
      activeAccountId: ACTIVE_1.id,
    });

    await useAccountStore.getState().deleteAccount(ACTIVE_1.id);

    expect(useAccountStore.getState().activeAccountId).toBe(ACTIVE_2.id);
    expect(storage.getItem("tradeNoteActiveAccount")).toBe(ACTIVE_2.id);
  });

  it("toggling rules.archived alone is NOT a Hard Stop config-lock loosening (fast path)", () => {
    const lockedAccount: Account = {
      id: "acc-hs",
      name: "Locked Prop",
      type: "Topstep - Challenge",
      initialBalance: 50000,
      rules: {
        trailingMaxDrawdown: 2000,
        enableHardStop: true,
        maxDailyLoss: 500,
        maxDailyLossType: "$",
        resetTime: "17:00",
        resetTz: "America/Chicago",
      },
    };
    expect(
      isAccountConfigChangeRelevant(lockedAccount, {
        rules: { ...lockedAccount.rules, archived: true },
      }),
    ).toBe(false);
    expect(
      isAccountConfigChangeRelevant(
        { ...lockedAccount, rules: { ...lockedAccount.rules, archived: true } },
        { rules: { ...lockedAccount.rules, archived: false } },
      ),
    ).toBe(false);
  });
});
