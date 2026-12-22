// @vitest-environment jsdom
/** The "open trades are not counted" line shows only where the firm counts open P&L. */
import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useTradeStore } from "@/store/useTradeStore";
import { installDomStubs } from "@/test-utils/componentMocks";
import { memoryStorage, createSupabaseMock } from "@/store/__tests__/storeTestHarness";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { useAccountStore, type Account } from "@/store/useAccountStore";
import Dashboard from "@/app/[locale]/page";

vi.mock("@/lib/supabase", async () => {
  const { createSupabaseMock: make } = await import("@/store/__tests__/storeTestHarness");
  return { supabase: make().client };
});
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("@/components/TradesLoadBanner", () => ({ TradesLoadBanner: () => null }));

beforeAll(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  createSupabaseMock();
  installDomStubs();
  usePreferenceStore.setState({ preferences: { timezone: "UTC" } as never, prefsLoaded: true });
});

afterEach(cleanup);

describe("open trades note", () => {
  it.each([
    ["Vest - Challenge", "Static", true],
    ["Topstep - Challenge", "Intraday", true],
    ["FTMO - Challenge", "Static", false],
    ["Topstep - Challenge", "End of Day", false],
  ])("%s, %s", (type, drawdownMode, shown) => {
    const account = { id: "a", name: "Mine", type, initialBalance: 50_000, rules: { trailingMaxDrawdown: 2000, drawdownMode } };
    useAccountStore.setState({ accounts: [account as unknown as Account], activeAccountId: "a" });
    render(<Dashboard />);
    expect(screen.queryByTestId("drawdown-open-note") !== null).toBe(shown);
  });

  it("replaces the note with the match date until a later trade is logged", () => {
    const brokerMatch = { at: "2026-03-10T12:00:00Z", balance: 50_200 };
    const account = { id: "a", name: "Mine", type: "Topstep - Challenge", initialBalance: 50_000, rules: { trailingMaxDrawdown: 2000, drawdownMode: "Intraday", brokerMatch } };
    useAccountStore.setState({ accounts: [account as unknown as Account], activeAccountId: "a" });
    const { rerender } = render(<Dashboard />);
    expect(screen.getByTestId("drawdown-match-note")).toBeDefined();
    expect(screen.queryByTestId("drawdown-open-note")).toBeNull();
    act(() => useTradeStore.setState({ trades: [{ id: "t", accountId: "a", pnl: 100, result: "Win", date: "2026-03-11T12:00:00Z", confluences: [] } as never] }));
    rerender(<Dashboard />);
    expect(screen.getByTestId("drawdown-match-note")).toBeDefined();
    expect(screen.getByTestId("drawdown-open-note")).toBeDefined();
  });

  it("shows the matched balance on the Balance card", () => {
    const account = { id: "a", name: "Mine", type: "Topstep - Challenge", initialBalance: 50_000, rules: { trailingMaxDrawdown: 2000, brokerMatch: { at: "2026-03-10T12:00:00Z", balance: 52_345 } } };
    useTradeStore.setState({ trades: [] });
    useAccountStore.setState({ accounts: [account as unknown as Account], activeAccountId: "a" });
    render(<Dashboard />);
    expect(screen.getAllByText("$52,345.00").length).toBeGreaterThan(0);
  });

  it("measures target progress from the matched balance, not the logged sum", () => {
    const brokerMatch = { at: "2026-03-10T12:00:00Z", balance: 48_500 };
    const account = { id: "a", name: "Mine", type: "Topstep - Challenge", initialBalance: 50_000, rules: { profitTarget: 3000, trailingMaxDrawdown: 2000, brokerMatch } };
    useTradeStore.setState({ trades: [{ id: "t", accountId: "a", pnl: 3000, result: "Win", date: "2026-03-11T12:00:00Z", confluences: [] } as never] });
    useAccountStore.setState({ accounts: [account as unknown as Account], activeAccountId: "a" });
    render(<Dashboard />);
    expect(screen.getByTestId("target-remaining").textContent).toContain("$1,500");
    expect(screen.getByText(/50\.0%/)).toBeDefined();
    expect(screen.queryByText("Dashboard.target_passed")).toBeNull();
  });
});
