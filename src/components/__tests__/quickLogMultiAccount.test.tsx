// @vitest-environment jsdom
/** Quick Log: one trade written to several accounts. */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { installDomStubs } from "@/test-utils/componentMocks";
import { memoryStorage, createSupabaseMock } from "@/store/__tests__/storeTestHarness";
import type { Account } from "@/store/useAccountStore";

vi.setConfig({ testTimeout: 30_000 });

const mock = vi.hoisted(() => ({
  current: null as null | ReturnType<typeof import("@/store/__tests__/storeTestHarness").createSupabaseMock>,
  toast: null as null | ReturnType<typeof import("@/test-utils/componentMocks").createToastSpy>,
}));
vi.mock("@/lib/supabase", () => ({
  get supabase() {
    return mock.current!.client;
  },
}));
// Unlike the shared mock, keep the values so account names can be asserted.
vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: object) =>
    values ? `${ns}.${key} ${JSON.stringify(values)}` : `${ns}.${key}`,
  useLocale: () => "en",
}));
vi.mock("sonner", async () => {
  const m = await import("@/test-utils/componentMocks");
  mock.toast = m.createToastSpy();
  return m.sonnerMock(mock.toast);
});
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("@/i18n/routing", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const acc = (id: string, rules: Record<string, unknown> = {}) =>
  ({ id, name: id.toUpperCase(), initialBalance: 50_000, rules }) as unknown as Account;
const A = acc("a", { defaultRiskValue: 100, defaultRiskType: "$" });
const B = acc("b", { defaultRiskValue: 200, defaultRiskType: "$" });
const C = acc("c");
const OLD = acc("old", { archived: true });

let addTrade: ReturnType<typeof vi.fn>;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const sent = () => addTrade.mock.calls.map((call) => call[0] as { accountId: string; pnl: number; riskAmount: number | null });
const chip = (name: string) => screen.getByRole("button", { name });
const amount = () => document.querySelector<HTMLInputElement>('input[type="number"][placeholder="0.00"]')!;
const submit = async () => {
  fireEvent.submit(document.querySelector("form")!);
  await settle();
};
const next = async () => {
  fireEvent.click(screen.getByTestId("quicklog-save-and-continue"));
  await settle();
};

const trade = (accountId: string, pnl: number) => ({ id: "t", account_id: accountId, pnl, date: new Date().toISOString() });
/** Every read returns `rows()`; the paged full-history read (`or`) then ends. */
function serveTrades(rows: () => unknown[]) {
  const from = vi.fn((table: string) => {
    let paged = false;
    const q: Record<string, unknown> = {};
    for (const k of ["select", "in", "gte", "lte", "order"]) q[k] = () => q;
    q.or = () => ((paged = true), q);
    q.limit = async () => ({ data: paged || table !== "trades" ? [] : rows(), error: null });
    // the payouts read ends on `order`, with no `limit`
    q.then = (done: (v: unknown) => unknown) => done({ data: [], error: null });
    return q;
  });
  mock.current!.client.from = from as never;
  return from;
}

async function open(accounts: Account[]) {
  const { useAccountStore } = await import("@/store/useAccountStore");
  useAccountStore.setState({ accounts, activeAccountId: "a" });
  const { QuickLogTradeModal } = await import("@/components/QuickLogTradeModal");
  const onClose = vi.fn();
  const el = (isOpen: boolean) => <QuickLogTradeModal isOpen={isOpen} onClose={onClose} />;
  const view = render(el(true));
  await settle();
  const toggle = async (isOpen: boolean) => { view.rerender(el(isOpen)); await settle(); };
  return { onClose, toggle };
}

beforeAll(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  mock.current = createSupabaseMock();
  installDomStubs();
});

beforeEach(async () => {
  mock.toast?.error.mockClear();
  const { useAuthStore } = await import("@/store/useAuthStore");
  const { useTradeStore } = await import("@/store/useTradeStore");
  addTrade = vi.fn(async () => {});
  useAuthStore.setState({ user: { id: "user-1" } as never });
  useTradeStore.setState({ trades: [], addTrade } as never);
});

describe("Quick Log with several accounts", () => {
  it("one account: no row, one insert", async () => {
    await open([A, OLD]);
    expect(screen.queryByTestId("quicklog-extra-accounts")).toBeNull();
    fireEvent.change(amount(), { target: { value: "50" } });
    await submit();
    expect(sent()).toMatchObject([{ accountId: "a", pnl: 50, riskAmount: 100 }]);
  });

  it("offers no archived account and writes three with own amount and risk", async () => {
    await open([A, B, C, OLD]);
    expect(screen.queryByRole("button", { name: "OLD" })).toBeNull();
    fireEvent.change(amount(), { target: { value: "50" } });
    fireEvent.click(chip("B"));
    fireEvent.click(chip("C"));
    fireEvent.change(screen.getByLabelText('QuickLog.extra_pnl_label {"name":"C"}'), { target: { value: "80" } });
    // A typed risk is for the main account only.
    fireEvent.change(screen.getByDisplayValue("100"), { target: { value: "25" } });
    await submit();
    expect(sent()).toMatchObject([
      { accountId: "a", pnl: 50, riskAmount: 25 },
      { accountId: "b", pnl: 50, riskAmount: 200 },
      { accountId: "c", pnl: 80, riskAmount: null },
    ]);
  });

  it("retry after a failure writes only the failed account", async () => {
    await open([A, B, C]);
    const written: string[] = [];
    let fail = true;
    addTrade.mockImplementation(async (t: { accountId: string }) => {
      if (t.accountId === "b" && fail) {
        fail = false;
        throw new Error("x");
      }
      written.push(t.accountId);
    });
    fireEvent.click(chip("B"));
    fireEvent.click(chip("C"));
    await submit();
    expect(mock.toast!.error.mock.calls[0][0]).toContain('"accounts":"B"');
    expect(screen.getByTestId("quicklog-partial-note").textContent).toContain("A, C");
    await submit();
    expect(written).toEqual(["a", "c", "b"]);
  });

  it("save and continue keeps the selection, closing clears it", async () => {
    const view = await open([A, B]);
    fireEvent.click(chip("B"));
    await next();
    expect(chip("B")).toHaveAttribute("aria-pressed", "true");
    await next();
    expect(sent().map((t) => t.accountId)).toEqual(["a", "b", "a", "b"]);
    await view.toggle(false);
    await view.toggle(true);
    expect(chip("B")).toHaveAttribute("aria-pressed", "false");
  });

  it("limit reached with Hard Stop off: note for main and extra, none below it", async () => {
    const { usePreferenceStore } = await import("@/store/usePreferenceStore");
    const { useTradeStore } = await import("@/store/useTradeStore");
    usePreferenceStore.setState({ preferences: { timezone: "UTC" } as never, prefsLoaded: true });
    const rules = { maxDailyLoss: 500, maxDailyLossType: "$", enableHardStop: false };
    const lose = (accountId: string, pnl: number) => ({ id: accountId, accountId, pnl, date: new Date().toISOString() });
    let extraPnl = -100;
    serveTrades(() => [trade("b", extraPnl)]);
    useTradeStore.setState({ trades: [lose("a", -100)] } as never);
    const view = await open([acc("a", rules), acc("b", rules)]);
    fireEvent.click(chip("B"));
    await settle();
    expect(screen.queryByTestId("after-limit-note")).toBeNull();
    expect(screen.queryByTestId("after-limit-note-b")).toBeNull();
    expect(screen.getByTestId("room-left-b").textContent).toContain("$400");

    extraPnl = -600;
    await act(async () => useTradeStore.setState({ trades: [lose("a", -600)] } as never));
    await settle();
    expect(screen.getByTestId("after-limit-note")).toBeInTheDocument();
    expect(screen.getByTestId("after-limit-note-b")).toBeInTheDocument();
    expect(screen.queryByTestId("room-left-b")).toBeNull();
    expect(screen.queryByTestId("hard-stop-banner")).toBeNull();
    await view.toggle(false);
  });

  it("room line: both numbers, only drawdown without a daily limit, nothing while loading", async () => {
    const { useTradeStore } = await import("@/store/useTradeStore");
    const { usePayoutStore } = await import("@/store/usePayoutStore");
    const { usePreferenceStore } = await import("@/store/usePreferenceStore");
    usePreferenceStore.setState({ preferences: { timezone: "UTC" } as never, prefsLoaded: true });
    usePayoutStore.setState({ allPayoutsLoaded: true, lastError: null });
    const loaded = { isLoading: false, loadError: null, isFullyLoaded: true, loadedAccountId: "a" };
    useTradeStore.setState(loaded as never);
    const line = () => screen.getByTestId("quicklog-room-left").textContent;
    const both = acc("a", { maxDailyLoss: 250, maxDailyLossType: "$", trailingMaxDrawdown: 900 });
    await open([both]);
    expect(line()).toContain('QuickLog.room_today {"amount":"$250"} · QuickLog.room_drawdown {"amount":"$900"}');

    const { useAccountStore } = await import("@/store/useAccountStore");
    await act(async () => useAccountStore.setState({ accounts: [acc("a", { trailingMaxDrawdown: 900 })] }));
    expect(line()).toBe('QuickLog.room_drawdown {"amount":"$900"}');

    await act(async () => useTradeStore.setState({ isFullyLoaded: false } as never));
    expect(line()).toBe("");
  });

  it("extra account: drawdown room, both numbers, nothing while loading, no read before selected", async () => {
    const { usePreferenceStore } = await import("@/store/usePreferenceStore");
    usePreferenceStore.setState({ preferences: { timezone: "UTC" } as never, prefsLoaded: true });
    const from = serveTrades(() => [trade("b", -20)]);
    await open([
      A,
      acc("b", { trailingMaxDrawdown: 100 }),
      acc("c", { maxDailyLoss: 500, maxDailyLossType: "$", trailingMaxDrawdown: 900 }),
    ]);
    expect(from).not.toHaveBeenCalledWith("trades");

    fireEvent.click(chip("B"));
    expect(screen.queryByTestId("room-left-b")).toBeNull();
    await settle();
    expect(screen.getByTestId("room-left-b").textContent).toBe('QuickLog.room_drawdown {"amount":"$80"}');

    serveTrades(() => [trade("c", -100)]);
    fireEvent.click(chip("C"));
    await settle();
    expect(screen.getByTestId("room-left-c").textContent).toBe(
      'QuickLog.room_today {"amount":"$400"} · QuickLog.room_drawdown {"amount":"$800"}',
    );
  });

  it("names a locked extra account", async () => {
    const { usePreferenceStore } = await import("@/store/usePreferenceStore");
    usePreferenceStore.setState({ preferences: { timezone: "UTC" } as never, prefsLoaded: true });
    mock.current!.client.from = vi.fn(() => {
      const q: Record<string, unknown> = {};
      for (const k of ["select", "in", "gte", "lte"]) q[k] = () => q;
      q.limit = async () => ({ data: [{ id: "t", account_id: "b", pnl: -900, date: new Date().toISOString() }], error: null });
      return q;
    }) as never;
    await open([A, acc("b", { dailyLossLimit: 500, maxDailyLoss: 500, enableHardStop: true })]);
    fireEvent.click(chip("B"));
    await settle();
    expect(screen.getByTestId("after-limit-note-b").textContent).toContain("B:");
  });

  it("room line appends daily profit target suffix (below, reached, and Privacy Mode)", async () => {
    const { useTradeStore } = await import("@/store/useTradeStore");
    const { usePayoutStore } = await import("@/store/usePayoutStore");
    const { usePreferenceStore } = await import("@/store/usePreferenceStore");
    usePreferenceStore.setState({ preferences: { timezone: "UTC", privacyMode: false } as never, prefsLoaded: true });
    usePayoutStore.setState({ allPayoutsLoaded: true, lastError: null });
    const loaded = { isLoading: false, loadError: null, isFullyLoaded: true, loadedAccountId: "a" };
    const nowIso = new Date().toISOString();
    useTradeStore.setState({ ...loaded, trades: [{ id: "t1", accountId: "a", pnl: 200, date: nowIso }] } as never);
    const withTarget = acc("a", { maxDailyLoss: 500, maxDailyLossType: "$", dailyProfitTarget: 500, dailyProfitTargetType: "$" });

    await open([withTarget]);
    expect(screen.getByTestId("quicklog-daily-target").textContent).toBe(
      'QuickLog.room_daily_target_left {"amount":"+$300"}',
    );

    // Privacy Mode masks the remaining dollar amount
    await act(async () =>
      usePreferenceStore.setState({ preferences: { timezone: "UTC", privacyMode: true } as never, prefsLoaded: true }),
    );
    expect(screen.getByTestId("quicklog-daily-target").textContent).toBe(
      'QuickLog.room_daily_target_left {"amount":"••••"}',
    );

    // Reached target shows emerald hit badge
    await act(async () =>
      useTradeStore.setState({ ...loaded, trades: [{ id: "t1", accountId: "a", pnl: 500, date: nowIso }] } as never),
    );
    const hit = screen.getByTestId("quicklog-daily-target");
    expect(hit.textContent).toBe("QuickLog.room_daily_target_hit");
    expect(hit.className).toContain("text-emerald-400");
  });
});
