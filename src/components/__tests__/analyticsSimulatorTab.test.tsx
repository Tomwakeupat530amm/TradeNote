// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type React from "react";
import { installDomStubs } from "@/test-utils/componentMocks";
import type { Account } from "@/store/useAccountStore";
import type { Trade } from "@/store/useTradeStore";

const h = vi.hoisted(() => ({
  searchParams: new URLSearchParams(),
  replace: vi.fn(),
  push: vi.fn(),
  pathname: "/analytics",
  toast: null as null | ReturnType<typeof import("@/test-utils/componentMocks").createToastSpy>,
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => h.searchParams,
}));
vi.mock("@/i18n/routing", () => ({
  useRouter: () => ({ replace: h.replace, push: h.push }),
  usePathname: () => h.pathname,
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [key: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("sonner", async () => {
  const m = await import("@/test-utils/componentMocks");
  h.toast = m.createToastSpy();
  return m.sonnerMock(h.toast);
});
vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      getSession: async () => ({ data: { session: null }, error: null }),
    },
  },
}));
vi.mock("chart.js", () => {
  class MockChart {
    static register = vi.fn();
    destroy = vi.fn();
  }
  return { Chart: MockChart, registerables: [] };
});
vi.mock("recharts", () => {
  const Stub = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  const Empty = () => null;
  return {
    ResponsiveContainer: Stub,
    AreaChart: Empty,
    Area: Empty,
    BarChart: Empty,
    Bar: Empty,
    Cell: Empty,
    ComposedChart: Empty,
    Line: Empty,
    Legend: Empty,
    XAxis: Empty,
    YAxis: Empty,
    CartesianGrid: Empty,
    ReferenceLine: Empty,
    Tooltip: Empty,
  };
});
vi.mock("@/components/AICoachModal", () => ({
  AICoachModal: () => null,
}));

const MOCK_ACCOUNT: Account = {
  id: "acc-topstep",
  name: "Topstep 100K",
  type: "Topstep - Challenge",
  initialBalance: 100000,
  rules: {
    profitTarget: 6000,
    maxPositions: 10,
    consistencyPercent: 50,
    trailingMaxDrawdown: 3500,
    drawdownMode: "End of Day",
    trailingLockMode: "starting_balance_plus",
    trailingLockOffset: 100,
    maxDailyLoss: 2000,
    maxDailyLossType: "$",
  },
};

const MOCK_TRADES: Trade[] = [
  {
    id: "t1",
    accountId: "acc-topstep",
    asset: "MNQ",
    lotSize: 2,
    pnl: 600,
    result: "Win",
    setup: "ORB",
    confluences: [],
    emotion: "Calm",
    mistake: "None",
    notes: "",
    date: "2026-10-10T14:00:00Z",
    riskAmount: 200,
    rMultiple: 3,
    riskIsEstimated: false,
  },
  {
    id: "t2",
    accountId: "acc-topstep",
    asset: "MNQ",
    lotSize: 2,
    pnl: 400,
    result: "Win",
    setup: "ORB",
    confluences: [],
    emotion: "Calm",
    mistake: "None",
    notes: "",
    date: "2026-10-11T14:00:00Z",
    riskAmount: 200,
    rMultiple: 2,
    riskIsEstimated: false,
  },
  {
    id: "t3",
    accountId: "acc-topstep",
    asset: "MNQ",
    lotSize: 2,
    pnl: -250,
    result: "Loss",
    setup: "ORB",
    confluences: [],
    emotion: "Calm",
    mistake: "None",
    notes: "",
    date: "2026-10-12T14:00:00Z",
    riskAmount: 250,
    rMultiple: -1,
    riskIsEstimated: false,
  },
];

beforeAll(() => {
  installDomStubs();
  // Stub Worker for useOptimizer in jsdom
  class MockWorker {
    addEventListener = vi.fn();
    removeEventListener = vi.fn();
    postMessage = vi.fn();
    terminate = vi.fn();
  }
  vi.stubGlobal("Worker", MockWorker);
});

beforeEach(async () => {
  vi.clearAllMocks();
  h.searchParams = new URLSearchParams();
  h.pathname = "/analytics";

  const { useAccountStore } = await import("@/store/useAccountStore");
  const { useTradeStore } = await import("@/store/useTradeStore");
  const { usePreferenceStore } = await import("@/store/usePreferenceStore");
  usePreferenceStore.setState({ preferences: { timezone: "UTC", currency: "USD" } as never, prefsLoaded: true });
  useAccountStore.setState({ accounts: [MOCK_ACCOUNT], activeAccountId: MOCK_ACCOUNT.id });
  useTradeStore.setState({
    trades: MOCK_TRADES,
    isLoading: false,
    isLoadingMore: false,
    loadError: null,
    isFullyLoaded: true,
    loadedAccountId: MOCK_ACCOUNT.id,
  });
});

describe("AnalyticsPage integrated Simulator sub-tab", () => {
  it("defaults to overview (Statistics) tab and does not render a duplicate /simulator link", async () => {
    const { default: AnalyticsPage } = await import("@/app/[locale]/analytics/page");
    render(<AnalyticsPage />);

    const overviewTab = screen.getByRole("tab", { name: /Analytics\.tab_overview/ });
    const simTab = screen.getByRole("tab", { name: /Analytics\.tab_simulator/ });
    expect(overviewTab).toHaveAttribute("aria-selected", "true");
    expect(simTab).toHaveAttribute("aria-selected", "false");

    // Statistics KPI & timeframe filter are visible on overview
    expect(screen.getByText("Analytics.filter_all")).toBeInTheDocument();
    expect(screen.getAllByText("Analytics.net_pnl").length).toBeGreaterThan(0);

    // No redundant standalone /simulator link
    expect(document.querySelector('a[href="/simulator"]')).toBeNull();
    expect(screen.queryByTestId("simulator-run")).toBeNull();
  });

  it("switches to SimulatorWorkspace on tab click and syncs URL query param", async () => {
    const { default: AnalyticsPage } = await import("@/app/[locale]/analytics/page");
    render(<AnalyticsPage />);

    const simTab = screen.getByRole("tab", { name: /Analytics\.tab_simulator/ });
    fireEvent.click(simTab);

    expect(simTab).toHaveAttribute("aria-selected", "true");
    expect(h.replace).toHaveBeenCalledWith("/analytics?tab=simulator", { scroll: false });
    expect(screen.getByTestId("simulator-run")).toBeInTheDocument();
    // Timeframe filter is scoped to Statistics tab so Simulator stays uncluttered
    expect(screen.queryByText("Analytics.filter_all")).toBeNull();
    // Embedded SimulatorWorkspace omits standalone Back to Analytics link
    expect(screen.queryByText("Simulator.back_to_analytics")).toBeNull();
  });

  it("opens Simulator directly when ?tab=simulator is present and syncs active account rules", async () => {
    h.searchParams = new URLSearchParams("tab=simulator");
    const { default: AnalyticsPage } = await import("@/app/[locale]/analytics/page");
    render(<AnalyticsPage />);

    const simTab = screen.getByRole("tab", { name: /Analytics\.tab_simulator/ });
    const overviewTab = screen.getByRole("tab", { name: /Analytics\.tab_overview/ });
    expect(simTab).toHaveAttribute("aria-selected", "true");
    expect(overviewTab).toHaveAttribute("aria-selected", "false");
    expect(screen.getByTestId("simulator-run")).toBeInTheDocument();

    // Active account name is shown on the Sync card, and clicking sync updates Simulator inputs
    expect(screen.getByText("Topstep 100K")).toBeInTheDocument();
    const syncButton = screen.getByRole("button", { name: /Simulator\.btn_sync/ });
    expect(syncButton).not.toBeDisabled();
    fireEvent.click(syncButton);

    // 2 wins ($600, $400 -> avg $500) and 1 loss (-$250 -> avg $250): WR = 67%, RR = 2, Balance = 100000
    expect(h.toast?.success).toHaveBeenCalledWith("Simulator.toast_sync_success");
    expect(screen.getByDisplayValue("100000")).toBeInTheDocument();
    expect(screen.getByDisplayValue("6000")).toBeInTheDocument();
    expect(screen.getByDisplayValue("3500")).toBeInTheDocument();
    expect(screen.getByDisplayValue("67")).toBeInTheDocument();

    // Switching back to Statistics clears ?tab=simulator
    fireEvent.click(overviewTab);
    expect(overviewTab).toHaveAttribute("aria-selected", "true");
    expect(h.replace).toHaveBeenCalledWith("/analytics", { scroll: false });
  });
});
