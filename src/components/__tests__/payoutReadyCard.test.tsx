// @vitest-environment jsdom
/** Payout card: answer line for a known program, nothing for an unknown size or unloaded payouts. */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { memoryStorage } from "@/store/__tests__/storeTestHarness";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { useAccountStore, type Account } from "@/store/useAccountStore";
import { usePayoutStore } from "@/store/usePayoutStore";
import { useTradeStore, type Trade } from "@/store/useTradeStore";
import { PayoutReadyCard } from "@/components/PayoutReadyCard";

vi.mock("@/lib/supabase", async () => {
  const { createSupabaseMock } = await import("@/store/__tests__/storeTestHarness");
  return { supabase: createSupabaseMock().client };
});
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());

const account = {
  id: "a", type: "Bulenox - Funded", initialBalance: 50_000,
  rules: { payoutProgram: "bulenox_master", trailingMaxDrawdown: 2500 },
} as unknown as Account;

beforeAll(() => vi.stubGlobal("localStorage", memoryStorage()));
beforeEach(() => {
  usePreferenceStore.setState({ preferences: { timezone: "UTC" } as never, prefsLoaded: true });
  useAccountStore.setState({ accounts: [account] });
  usePayoutStore.setState({ payouts: [], allPayoutsLoaded: true });
  const trades = [{ id: "t", accountId: "a", date: "2026-03-01T12:00:00Z", pnl: 100 }] as Trade[];
  useTradeStore.setState({ trades, isLoading: false, loadError: null, isFullyLoaded: true, loadedAccountId: "a" });
});

describe("PayoutReadyCard", () => {
  it("says what is missing", () => {
    render(<PayoutReadyCard account={account} />);
    expect(screen.getByTestId("payout-ready").textContent).toContain("PayoutReady.not_ready");
    expect(screen.getByTestId("payout-row-days").textContent).toContain("PayoutReady.short_days");
    expect(screen.getByTestId("payout-inactive")).toBeTruthy();
    expect(screen.getByTestId("payout-schedule")).toBeTruthy();
    expect(screen.queryByTestId("payout-record-link")).toBeNull();
  });

  it("shows weekly schedule for Momentum, hides it for Fast Track, and links to /accounts when eligible", () => {
    const tenDays = Array.from({ length: 10 }, (_, i) => ({
      id: `t-${i}`,
      accountId: "a",
      date: `2026-03-${String(i + 1).padStart(2, "0")}T12:00:00Z`,
      pnl: 360,
    })) as Trade[];
    useTradeStore.setState({ trades: tenDays, isLoading: false, loadError: null, isFullyLoaded: true, loadedAccountId: "a" });

    const { unmount } = render(<PayoutReadyCard account={account} />);
    const link = screen.getByTestId("payout-record-link");
    expect(link).toHaveAttribute("href", "/en/accounts");
    expect(screen.getByTestId("payout-schedule")).toBeTruthy();
    unmount();

    const momentum = { ...account, rules: { ...account.rules, payoutProgram: "bulenox_momentum" } } as unknown as Account;
    const m = render(<PayoutReadyCard account={momentum} />);
    expect(screen.getByTestId("payout-schedule")).toBeTruthy();
    m.unmount();

    const fastTrack = { ...account, rules: { ...account.rules, payoutProgram: "bulenox_fast_track" } } as unknown as Account;
    render(<PayoutReadyCard account={fastTrack} />);
    expect(screen.queryByTestId("payout-schedule")).toBeNull();
  });

  it("opens the payout modal instead of linking when onRecordPayout is given", () => {
    const trades = Array.from({ length: 10 }, (_, i) => ({
      id: `t-${i}`, accountId: "a", date: `2026-03-${String(i + 1).padStart(2, "0")}T12:00:00Z`, pnl: 360,
    })) as Trade[];
    useTradeStore.setState({ trades });
    const onRecordPayout = vi.fn();
    render(<PayoutReadyCard account={account} onRecordPayout={onRecordPayout} />);
    const button = screen.getByTestId("payout-record-link");
    expect(button).not.toHaveAttribute("href");
    fireEvent.click(button);
    expect(onRecordPayout).toHaveBeenCalledOnce();
  });

  it("does not conclude after a broker match", () => {
    const matched = { ...account, rules: { ...account.rules, brokerMatch: { at: "2026-02-28T00:00:00Z", balance: 57_000 } } };
    render(<PayoutReadyCard account={matched} />);
    expect(screen.getByTestId("payout-ready").textContent).toContain("PayoutReady.history_incomplete");
    expect(screen.getByTestId("payout-row-bestDay")).toBeTruthy();
    expect(screen.queryByTestId("payout-record-link")).toBeNull();
  });

  it("renders nothing for an unknown size or before payouts load", () => {
    expect(render(<PayoutReadyCard account={{ ...account, initialBalance: 60_000 }} />).container).toBeEmptyDOMElement();
    usePayoutStore.setState({ allPayoutsLoaded: false });
    expect(render(<PayoutReadyCard account={account} />).container).toBeEmptyDOMElement();
  });
});
