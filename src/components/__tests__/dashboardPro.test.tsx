// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { installDomStubs } from "@/test-utils/componentMocks";
import { memoryStorage, createSupabaseMock } from "@/store/__tests__/storeTestHarness";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { useAccountStore, type Account } from "@/store/useAccountStore";
import { useTradeStore, type Trade } from "@/store/useTradeStore";
import { usePayoutStore } from "@/store/usePayoutStore";
import Dashboard from "@/app/[locale]/page";

vi.mock("@/lib/supabase", async () => {
  const { createSupabaseMock: make } = await import("@/store/__tests__/storeTestHarness");
  return { supabase: make().client };
});
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("sonner", async () => {
  const m = await import("@/test-utils/componentMocks");
  return m.sonnerMock(m.createToastSpy());
});
vi.mock("@/i18n/routing", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("@/components/TradesLoadBanner", () => ({ TradesLoadBanner: () => null }));

const NOW = new Date("2026-03-11T12:00:00Z");

const CHALLENGE_ACC: Account = {
  id: "acc-challenge",
  name: "Topstep 50K",
  type: "Topstep - Challenge",
  initialBalance: 50_000,
  rules: {
    drawdownMode: "End of Day",
    trailingMaxDrawdown: 2000,
    profitTarget: 3000,
    maxDailyLoss: 500,
    maxDailyLossType: "$",
    consistencyPercent: 40,
    defaultRiskType: "$",
    defaultRiskValue: 100,
  },
};

const FUNDED_ACC: Account = {
  id: "acc-funded",
  name: "Apex 50K Funded",
  type: "Apex - Funded",
  initialBalance: 50_000,
  rules: {
    drawdownMode: "Intraday",
    trailingMaxDrawdown: 2500,
    maxDailyLoss: 1000,
    maxDailyLossType: "$",
    defaultRiskType: "$",
    defaultRiskValue: 500,
  },
};

function makeTrade(overrides: Partial<Trade> & { id: string }): Trade {
  return {
    accountId: CHALLENGE_ACC.id,
    asset: "MNQ",
    lotSize: 2,
    pnl: 100,
    result: "Win",
    setup: "Breakout",
    confluences: [],
    emotion: "Calm",
    mistake: "None",
    notes: "",
    date: "2026-03-11T10:00:00Z",
    riskAmount: 100,
    rMultiple: 1,
    riskIsEstimated: false,
    ...overrides,
  };
}

beforeAll(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  createSupabaseMock();
  installDomStubs();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  usePreferenceStore.setState({ preferences: { timezone: "UTC" } as never, prefsLoaded: true });
  useAccountStore.setState({
    accounts: [CHALLENGE_ACC, FUNDED_ACC],
    activeAccountId: CHALLENGE_ACC.id,
  });
  useTradeStore.setState({ trades: [] });
  usePayoutStore.setState({ payouts: [] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Dashboard Pro", () => {
  it("renders the risk priority section above the overview metrics section", () => {
    useTradeStore.setState({
      trades: [makeTrade({ id: "t-1", pnl: -100, result: "Loss" })],
    });
    render(<Dashboard />);

    const riskSection = screen.getByTestId("risk-priority-section");
    const overviewSection = screen.getByTestId("overview-metrics-section");
    const pos = riskSection.compareDocumentPosition(overviewSection);
    expect(Boolean(pos & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(riskSection).toContainElement(screen.getByTestId("drawdown-card"));
    expect(screen.getByTestId("drawdown-card")).toContainElement(screen.getByTestId("today-risk-panel"));
  });

  it("switches active account via the header Account Switcher dropdown", () => {
    render(<Dashboard />);

    const trigger = screen.getByTestId("account-switcher-trigger");
    expect(trigger.textContent).toContain("Topstep 50K");

    fireEvent.click(trigger);
    expect(screen.getByTestId("account-switcher-menu")).toBeInTheDocument();
    expect(screen.getByTestId(`account-option-${CHALLENGE_ACC.id}`)).toHaveAttribute("aria-selected", "true");

    fireEvent.click(screen.getByTestId(`account-option-${FUNDED_ACC.id}`));
    expect(useAccountStore.getState().activeAccountId).toBe(FUNDED_ACC.id);
    expect(screen.queryByTestId("account-switcher-menu")).toBeNull();
    expect(screen.getByTestId("account-switcher-trigger").textContent).toContain("Apex 50K Funded");
    expect(screen.getByTestId("target-card-title").textContent).toBe("Dashboard.funded_payout_target");
  });

  it("closes Account Switcher dropdown on Escape key", () => {
    render(<Dashboard />);
    fireEvent.click(screen.getByTestId("account-switcher-trigger"));
    expect(screen.getByTestId("account-switcher-menu")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("account-switcher-menu")).toBeNull();
  });

  it("excludes archived accounts from Dashboard Account Switcher and switches away if active account is archived", async () => {
    const archivedAcc: Account = {
      ...FUNDED_ACC,
      id: "acc-archived",
      name: "Blown Eval Archived",
      rules: { ...FUNDED_ACC.rules, archived: true },
    };
    useAccountStore.setState({
      accounts: [archivedAcc, CHALLENGE_ACC, FUNDED_ACC],
      activeAccountId: archivedAcc.id,
    });

    render(<Dashboard />);

    await waitFor(() => {
      expect(useAccountStore.getState().activeAccountId).toBe(CHALLENGE_ACC.id);
    });

    fireEvent.click(screen.getByTestId("account-switcher-trigger"));
    expect(screen.getByTestId(`account-option-${CHALLENGE_ACC.id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`account-option-${FUNDED_ACC.id}`)).toBeInTheDocument();
    expect(screen.queryByTestId(`account-option-${archivedAcc.id}`)).toBeNull();
  });

  it("renders 1R & Safety Pill with safe/danger levels from calculateAccount1RRisk", () => {
    render(<Dashboard />);
    // Challenge: maxDD $2000 / 1R $100 = 20 bullets => safe
    expect(screen.getByTestId("one-r-safety-pill").textContent).toContain("Dashboard.safety_safe");

    // Switch to Funded: maxDD $2500 / 1R $500 = 5 bullets => danger
    fireEvent.click(screen.getByTestId("account-switcher-trigger"));
    fireEvent.click(screen.getByTestId(`account-option-${FUNDED_ACC.id}`));
    expect(screen.getByTestId("one-r-safety-pill").textContent).toContain("Dashboard.safety_danger");
  });

  it("syncs Drawdown, Safe Buffer, Hard Stop distance, and Target Remaining when toggling USD <-> R", () => {
    // 1 trade today: -$100 -> daily buffer $400 (4.00R), drawdown $100 (1.00R), buffer $1900 (19.00R),
    // target $3000 - (-$100) = $3100 remaining (31.0R).
    useTradeStore.setState({
      trades: [makeTrade({ id: "t-1", pnl: -100, result: "Loss", date: "2026-03-11T10:00:00Z" })],
    });
    render(<Dashboard />);

    expect(screen.getByTestId("hard-stop-distance").textContent).toBe("$400");
    expect(screen.getByTestId("drawdown-current").textContent).toBe("$100");
    expect(screen.getByTestId("drawdown-buffer").textContent).toBe("$1,900");
    expect(screen.getByTestId("target-remaining").textContent).toContain("$3,100");
    expect(screen.getByTestId("target-remaining").textContent).toContain("~31.0R");

    fireEvent.click(screen.getByTestId("unit-toggle-r"));

    expect(screen.getByTestId("hard-stop-distance").textContent).toBe("4.00R");
    expect(screen.getByTestId("drawdown-current").textContent).toBe("1.00R");
    expect(screen.getByTestId("drawdown-buffer").textContent).toBe("19.00R");
    expect(screen.getByTestId("target-remaining").textContent).toContain("31.0R");
  });

  it("shows actionable Consistency guidance for both safe and violated states", () => {
    // Safe: 3 days x $300 = $900 total (33.3% <= 40%)
    useTradeStore.setState({
      trades: [
        makeTrade({ id: "t-1", pnl: 300, date: "2026-03-08T10:00:00Z" }),
        makeTrade({ id: "t-2", pnl: 300, date: "2026-03-09T10:00:00Z" }),
        makeTrade({ id: "t-3", pnl: 300, date: "2026-03-10T10:00:00Z" }),
      ],
    });
    const { rerender } = render(<Dashboard />);
    expect(screen.getByTestId("consistency-guidance").textContent).toBe("Dashboard.consistency_safe_headroom");

    // Violated: single day $1000 + another day $500 -> 66.7% > 40%
    useTradeStore.setState({
      trades: [
        makeTrade({ id: "t-a", pnl: 1000, date: "2026-03-09T10:00:00Z" }),
        makeTrade({ id: "t-b", pnl: 500, date: "2026-03-10T10:00:00Z" }),
      ],
    });
    rerender(<Dashboard />);
    expect(screen.getByTestId("consistency-guidance").textContent).toBe("Dashboard.consistency_needed_to_clear");
  });

  it("displays multiple non-breach discipline warnings simultaneously on Dashboard", () => {
    const cappedAccount: Account = {
      ...CHALLENGE_ACC,
      rules: { ...CHALLENGE_ACC.rules, maxTradesPerDay: 2 },
    };
    useAccountStore.setState({ accounts: [cappedAccount], activeAccountId: cappedAccount.id });
    useTradeStore.setState({
      trades: [
        makeTrade({ id: "t-1", pnl: -200, result: "Loss", date: "2026-03-11T09:00:00Z" }),
        makeTrade({ id: "t-2", pnl: -200, result: "Loss", date: "2026-03-11T10:00:00Z" }),
      ],
    });
    render(<Dashboard />);

    const panelText = screen.getByTestId("today-risk-panel").textContent ?? "";
    expect(panelText).toContain("Cockpit.warning_loss_title");
    expect(panelText).toContain("Cockpit.max_trades_reached_title");
    expect(panelText).toContain("Cockpit.cool_down_title");
    expect(panelText).not.toContain("Cockpit.hard_stop_breached_title");
  });

  it("renders latest 5 trades for active account with Long/Short badges and opens edit drawer on click", () => {
    const list: Trade[] = [
      ...Array.from({ length: 7 }, (_, i) =>
        makeTrade({
          id: `tr-${i + 1}`,
          asset: i === 6 ? "XAUUSD" : "MNQ",
          side: i === 6 ? "Long" : i === 5 ? "Short" : null,
          pnl: (i + 1) * 50,
          date: new Date(NOW.getTime() - (7 - i) * 60_000).toISOString(),
        }),
      ),
      makeTrade({
        id: "other-acc-trade",
        accountId: FUNDED_ACC.id,
        asset: "BTCUSDT",
        pnl: 999,
        date: NOW.toISOString(),
      }),
    ];
    useTradeStore.setState({ trades: list });
    render(<Dashboard />);

    const recentList = screen.getByTestId("recent-trades-list");
    expect(recentList.querySelectorAll("button")).toHaveLength(5);
    expect(screen.getByTestId("recent-trade-row-tr-7")).toBeInTheDocument();
    expect(screen.getByTestId("recent-trade-row-tr-3")).toBeInTheDocument();
    expect(screen.queryByTestId("recent-trade-row-tr-2")).toBeNull();
    expect(screen.queryByTestId("recent-trade-row-other-acc-trade")).toBeNull();
    expect(screen.getByTestId("recent-trade-side-tr-7").textContent).toBe("Journal.side_long");
    expect(screen.getByTestId("recent-trade-side-tr-6").textContent).toBe("Journal.side_short");

    // Clicking a trade row opens TradeSlideOverDrawer in edit mode
    fireEvent.click(screen.getByTestId("recent-trade-row-tr-7"));
    expect(screen.getByText("SlideOverDrawer.title_edit")).toBeInTheDocument();
  });

  it("renders smart empty state when active account has 0 trades and opens QuickLog modal on CTA click", async () => {
    render(<Dashboard />);

    expect(screen.getByTestId("recent-trades-empty")).toBeInTheDocument();
    expect(screen.getByTestId("empty-open-journal")).toHaveAttribute("href", "/en/journal");

    fireEvent.click(screen.getByTestId("empty-log-first-trade"));
    await waitFor(() => {
      expect(screen.getByText("QuickLog.modal_title")).toBeInTheDocument();
    }, { timeout: 5000 });
  });
});
