// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, renderHook } from "@testing-library/react";
import { EMPTY_VALUE, PRIVACY_MASK, formatMoney, maskMoney } from "@/lib/format";
import { useFormat } from "@/lib/useFormat";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { TodayRiskPanel } from "@/components/TodayRiskPanel";
import type { Account } from "@/store/useAccountStore";
import type { Trade } from "@/store/useTradeStore";

vi.mock("@/lib/supabase", async () => {
  const { createSupabaseMock } = await import("@/store/__tests__/storeTestHarness");
  return { supabase: createSupabaseMock().client };
});
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());

const ACC = {
  id: "acc-1",
  name: "Vest 25K",
  type: "Vest - Challenge",
  initialBalance: 25_000,
  rules: { trailingMaxDrawdown: 2000, maxDailyLoss: 500, maxDailyLossType: "$", defaultRiskType: "$", defaultRiskValue: 100 },
} as unknown as Account;

describe("maskMoney helper", () => {
  it("masks formatted money strings to PRIVACY_MASK when privacyMode is true", () => {
    expect(maskMoney(formatMoney(1250.5), true)).toBe(PRIVACY_MASK);
    expect(maskMoney(formatMoney(-300, { sign: "always" }), true)).toBe("••••");
    expect(maskMoney(formatMoney(0), true)).toBe("••••");
  });

  it("returns original formatted string when privacyMode is false", () => {
    expect(maskMoney("$1,250.50", false)).toBe("$1,250.50");
    expect(maskMoney("-$300.00", false)).toBe("-$300.00");
  });

  it("preserves EMPTY_VALUE even when privacyMode is true", () => {
    expect(maskMoney(EMPTY_VALUE, true)).toBe(EMPTY_VALUE);
    expect(maskMoney("", true)).toBe("");
  });
});

describe("useFormat with Privacy Mode", () => {
  beforeEach(() => {
    usePreferenceStore.setState({
      preferences: { timezone: "UTC", privacyMode: false } as never,
      prefsLoaded: true,
    });
  });

  it("formats normally when privacyMode is false", () => {
    const { result } = renderHook(() => useFormat());
    expect(result.current.privacyMode).toBe(false);
    expect(result.current.money(1234.5)).toBe("$1,234.50");
    expect(result.current.compactMoney(25000)).toBe("$25K");
    expect(result.current.r(2.5, { sign: "always" })).toBe("+2.50R");
  });

  it("masks money and compactMoney when privacyMode is true, while keeping R and percent visible", () => {
    usePreferenceStore.setState({
      preferences: { timezone: "UTC", privacyMode: true } as never,
      prefsLoaded: true,
    });
    const { result } = renderHook(() => useFormat());
    expect(result.current.privacyMode).toBe(true);
    expect(result.current.money(1234.5)).toBe("••••");
    expect(result.current.compactMoney(25000)).toBe("••••");
    expect(result.current.money(1234.5, { respectPrivacy: false })).toBe("$1,234.50");
    expect(result.current.r(2.5, { sign: "always" })).toBe("+2.50R");
    expect(result.current.percentValue(65)).toBe("65.0%");
  });
});

describe("TodayRiskPanel under Privacy Mode", () => {
  it("masks Today PnL and Hard Stop distance while keeping alert tone and breach banner", () => {
    usePreferenceStore.setState({
      preferences: { timezone: "UTC", privacyMode: true } as never,
      prefsLoaded: true,
    });
    const nowIso = new Date().toISOString();
    const trades = [
      { id: "t-1", accountId: "acc-1", pnl: -600, riskAmount: 100, date: nowIso },
    ] as Trade[];

    render(React.createElement(TodayRiskPanel, { account: ACC, trades, viewUnit: "USD" }));
    const pnlEl = screen.getByTestId("today-pnl");
    expect(pnlEl.textContent).toBe("••••");
    expect(pnlEl).toHaveClass("text-rose-400");
    expect(screen.getByTestId("hard-stop-distance").textContent).toBe("••••");
    expect(screen.getByRole("alert").textContent).toContain("Cockpit.hard_stop_breached_title");
  });
});
