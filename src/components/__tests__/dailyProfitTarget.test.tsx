// @vitest-environment jsdom
/** Daily Profit Target: TodayRiskPanel formatted values & Privacy Mode masking. */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { installDomStubs } from "@/test-utils/componentMocks";
import { memoryStorage, createSupabaseMock } from "@/store/__tests__/storeTestHarness";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import type { Account } from "@/store/useAccountStore";
import type { Trade } from "@/store/useTradeStore";
import { TodayRiskPanel } from "@/components/TodayRiskPanel";

vi.mock("@/lib/supabase", async () => {
  const { createSupabaseMock: make } = await import("@/store/__tests__/storeTestHarness");
  return { supabase: make().client };
});
vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: object) =>
    values ? `${ns}.${key} ${JSON.stringify(values)}` : `${ns}.${key}`,
  useLocale: () => "en",
}));

const NOW = new Date("2026-03-11T12:00:00Z");
const ACC = {
  id: "acc-1",
  name: "Mine",
  type: "Personal",
  initialBalance: 50_000,
  rules: {
    trailingMaxDrawdown: 2000,
    maxDailyLoss: 500,
    maxDailyLossType: "$",
    dailyProfitTarget: 1,
    dailyProfitTargetType: "%",
  },
} as unknown as Account;

const trade = (pnl: number): Trade =>
  ({ id: "t-1", accountId: "acc-1", pnl, riskAmount: 100, date: NOW.toISOString() }) as Trade;

beforeAll(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  createSupabaseMock();
  installDomStubs();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  usePreferenceStore.setState({ preferences: { timezone: "UTC", privacyMode: false } as never, prefsLoaded: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("TodayRiskPanel daily profit target formatting & Privacy Mode", () => {
  it("formats signed PnL, target, and percentage when Privacy Mode is off", () => {
    const view = render(<TodayRiskPanel account={ACC} trades={[trade(250)]} viewUnit="USD" />);
    expect(screen.getByTestId("daily-profit-target-strip").textContent).toBe(
      'Cockpit.daily_profit_target_progress {"pnl":"+$250","target":"+$500","pct":50}',
    );
    view.unmount();

    render(<TodayRiskPanel account={ACC} trades={[trade(600)]} viewUnit="USD" />);
    expect(screen.getByTestId("daily-profit-target-strip").textContent).toBe(
      'Cockpit.daily_profit_target_reached {"target":"+$500"}',
    );
  });

  it("masks monetary values under Privacy Mode while keeping progress percentage", () => {
    usePreferenceStore.setState({ preferences: { timezone: "UTC", privacyMode: true } as never, prefsLoaded: true });

    const view = render(<TodayRiskPanel account={ACC} trades={[trade(250)]} viewUnit="USD" />);
    expect(screen.getByTestId("daily-profit-target-strip").textContent).toBe(
      'Cockpit.daily_profit_target_progress {"pnl":"••••","target":"••••","pct":50}',
    );
    view.unmount();

    render(<TodayRiskPanel account={ACC} trades={[trade(600)]} viewUnit="USD" />);
    expect(screen.getByTestId("daily-profit-target-strip").textContent).toBe(
      'Cockpit.daily_profit_target_reached {"target":"••••"}',
    );
  });
});
