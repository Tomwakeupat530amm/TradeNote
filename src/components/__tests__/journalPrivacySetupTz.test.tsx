// @vitest-environment jsdom
/** Trade detail and calendar day list: 1R masked, no unrated setup badge, times in the trading-day zone. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import type { Trade } from "@/store/useTradeStore";
import { UNRATED } from "@/lib/psychology";
import { TradeViewDetails } from "@/components/TradeViewDetails";
import { JournalCalendarView } from "@/components/JournalCalendarView";

vi.mock("@/lib/supabase", async () => {
  const { createSupabaseMock } = await import("@/store/__tests__/storeTestHarness");
  return { supabase: createSupabaseMock().client };
});
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());

const trade = (setup: string): Trade => ({
  id: "t", accountId: "a", asset: "MNQ", lotSize: 1, pnl: 50, result: "Win", setup, confluences: [],
  emotion: UNRATED, mistake: UNRATED, notes: "", date: new Date().toISOString(), riskAmount: 125,
  rMultiple: 0.4, riskIsEstimated: false,
});

const dayKey = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kathmandu" }).format(new Date(iso));

beforeEach(() => {
  usePreferenceStore.setState({
    preferences: { timezone: "Asia/Kathmandu", privacyMode: true } as never,
    prefsLoaded: true,
  });
});

describe("journal privacy, setup badge and time zone", () => {
  it("masks 1R and hides the unrated setup badge but keeps a legacy one", () => {
    const view = render(<TradeViewDetails trade={trade(UNRATED)} setZoomImageSrc={() => {}} onEdit={() => {}} onDelete={() => {}} onClose={() => {}} />);
    expect(view.container.textContent).not.toContain("125");
    expect(view.container.textContent).not.toContain(UNRATED);
    expect(view.container.querySelector('[class*="bg-blue-500/10"]')).toBeNull();
    view.rerender(<TradeViewDetails trade={trade("Breakout")} setZoomImageSrc={() => {}} onEdit={() => {}} onDelete={() => {}} onClose={() => {}} />);
    expect(view.container.textContent).toContain("Breakout");
  });

  it("shows the calendar row time in the trading-day zone", () => {
    const row = trade(UNRATED);
    render(<JournalCalendarView trades={[row]} calendarDate={new Date(row.date)} setCalendarDate={() => {}}
      selectedCalendarDate={new Date(dayKey(row.date) + "T00:00:00")} setSelectedCalendarDate={() => {}}
      onSelectTrade={() => {}} onSwitchToTable={() => {}} />);
    const time = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Kathmandu" }).format(new Date(row.date));
    expect(document.body.textContent).toContain(`${time} •`);
  });
});
