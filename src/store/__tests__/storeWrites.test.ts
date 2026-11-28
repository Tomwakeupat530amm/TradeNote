// Real stores against a recording Supabase stub: review upserts, addAccount, notification read marks.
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
import { useReviewStore } from "@/store/useReviewStore";
import { useNotificationStore } from "@/store/useNotificationStore";

const call = (table: string, op: string) => h.calls.find((c) => c[0] === table && c[1] === op)?.slice(2);

beforeEach(() => {
  h.calls.length = 0;
  h.row = {};
  useAuthStore.setState({ user: { id: "u1" } as never });
});

describe("store writes", () => {
  it("daily review upserts on (user_id, date)", async () => {
    h.row = { id: "r1", date: "2026-11-27", rating: 4 };
    await useReviewStore.getState().saveReview({ date: "2026-11-27", rating: 4 } as never);
    const [payload, opts] = call("daily_reviews", "upsert")!;
    expect(payload).toMatchObject({ user_id: "u1", date: "2026-11-27", rating: 4 });
    expect(opts).toEqual({ onConflict: "user_id, date" });
    expect(useReviewStore.getState().currentReview?.id).toBe("r1");
  });

  it("periodic review upserts on (user_id, period_type, start_date) and replaces by id", async () => {
    h.row = { id: "p1", user_id: "u1", period_type: "week", start_date: "2026-11-23", rating: 5 };
    useReviewStore.setState({ periodicReviews: [{ id: "p1", rating: 1 } as never] });
    await useReviewStore.getState().savePeriodicReview({ periodType: "week", startDate: "2026-11-23" } as never);
    expect(call("periodic_reviews", "upsert")![1]).toEqual({ onConflict: "user_id, period_type, start_date" });
    expect(useReviewStore.getState().periodicReviews.map((r) => r.rating)).toEqual([5]);
  });

  it("addAccount inserts for the signed-in user and selects the new account", async () => {
    h.row = { id: "a2", name: "New", type: "Personal", initial_balance: 1000, rules: {} };
    useAccountStore.setState({ accounts: [], activeAccountId: null });
    await useAccountStore.getState().addAccount({ name: "New", type: "Personal", initialBalance: 1000, rules: {} } as never);
    expect(call("accounts", "insert")![0]).toEqual([expect.objectContaining({ user_id: "u1", initial_balance: 1000 })]);
    expect(useAccountStore.getState().activeAccountId).toBe("a2");
  });

  it("notifications: markAsRead and markAllAsRead write is_read and update the unread count", async () => {
    useNotificationStore.setState({
      notifications: [{ id: "n1", isRead: false }, { id: "n2", isRead: false }] as never,
      unreadCount: 2,
    });
    await useNotificationStore.getState().markAsRead("n1");
    expect(call("notifications", "update")).toEqual([{ is_read: true }]);
    expect(useNotificationStore.getState().unreadCount).toBe(1);
    await useNotificationStore.getState().markAllAsRead();
    expect(h.calls).toContainEqual(["notifications", "eq", "user_id", "u1"]);
    expect(useNotificationStore.getState().unreadCount).toBe(0);
  });
});
