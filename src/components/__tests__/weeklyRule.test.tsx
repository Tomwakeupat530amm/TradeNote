// @vitest-environment jsdom
/** One rule for this week: hidden while loading, rule + cost + violations once loaded. */
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { memoryStorage } from "@/store/__tests__/storeTestHarness";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { useAccountStore, type Account } from "@/store/useAccountStore";
import { useTradeStore, type Trade } from "@/store/useTradeStore";
import { WeeklyRule } from "@/components/WeeklyRule";

vi.mock("@/lib/supabase", async () => {
  const { createSupabaseMock } = await import("@/store/__tests__/storeTestHarness");
  return { supabase: createSupabaseMock().client };
});
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());

const trades = ["14T09:00", "14T09:01", "15T09:00", "15T09:01"].map((d, i) => ({
  id: `t${i}`, accountId: "a", date: `2026-12-${d}:00Z`, pnl: -50, riskAmount: null,
})) as Trade[];

beforeAll(() => vi.stubGlobal("localStorage", memoryStorage()));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
  usePreferenceStore.setState({ preferences: { timezone: "UTC" } as never, prefsLoaded: true });
  useAccountStore.setState({ accounts: [{ id: "a", initialBalance: 10_000, rules: {} } as unknown as Account] });
  useTradeStore.setState({ trades, isLoading: false, loadError: null, isFullyLoaded: true, loadedAccountId: "a" });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("WeeklyRule", () => {
  it("renders nothing while loading or for an account that is not loaded", () => {
    useTradeStore.setState({ isLoading: true });
    const loading = render(<WeeklyRule accountId="a" />);
    expect(loading.container).toBeEmptyDOMElement();
    useTradeStore.setState({ isLoading: false, loadedAccountId: "other" });
    expect(render(<WeeklyRule accountId="a" compact />).container).toBeEmptyDOMElement();
  });

  it("shows the rule, its cost and a clean week; compact shows the rule only", () => {
    render(<WeeklyRule accountId="a" />);
    expect(screen.getByTestId("weekly-rule").textContent).toBe(
      "WeeklyRule.label: WeeklyRule.rule_quickReentryWeeklyRule.costWeeklyRule.clean",
    );
    render(<WeeklyRule accountId="a" compact />);
    expect(screen.getByTestId("weekly-rule-compact").textContent).toBe("WeeklyRule.label: WeeklyRule.rule_quickReentry");
  });
});
