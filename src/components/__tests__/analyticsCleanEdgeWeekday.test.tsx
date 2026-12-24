// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type React from "react";
import { installDomStubs } from "@/test-utils/componentMocks";
import { PRIVACY_MASK } from "@/lib/format";
import type { Account } from "@/store/useAccountStore";
import type { Trade } from "@/store/useTradeStore";

const h = vi.hoisted(() => ({
  searchParams: new URLSearchParams(),
  replace: vi.fn(),
  push: vi.fn(),
  pathname: "/analytics",
  barChartProps: [] as Array<{ data?: unknown[] }>,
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
vi.mock("sonner", async () => (await import("@/test-utils/componentMocks")).sonnerMock());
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
  const BarChart = ({ data, children }: { data?: unknown[]; children?: React.ReactNode }) => {
    h.barChartProps.push({ data });
    return (
      <div data-testid="recharts-barchart" data-points={JSON.stringify(data ?? [])}>
        {children}
      </div>
    );
  };
  return {
    ResponsiveContainer: Stub,
    AreaChart: Empty,
    Area: Empty,
    BarChart,
    Bar: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
    Cell: ({ fill }: { fill?: string }) => <span data-testid="bar-cell" data-fill={fill} />,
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
  id: "acc-1",
  name: "Vest 50K",
  type: "Vest - Challenge",
  initialBalance: 50000,
  rules: {
    trailingMaxDrawdown: 2000,
    resetTime: "20:00",
    resetTz: "America/New_York",
  },
};

function makeTrade(overrides: Partial<Trade> = {}): Trade {
  const pnl = overrides.pnl ?? 100;
  return {
    id: "t-1",
    accountId: "acc-1",
    asset: "BTC-PERP",
    lotSize: 1,
    pnl,
    result: overrides.result ?? (pnl > 0 ? "Win" : pnl < 0 ? "Loss" : "Break Even"),
    setup: "Unrated",
    confluences: [],
    emotion: "Calm",
    mistake: "None",
    notes: "",
    date: "2026-12-14T15:00:00Z", // Mon
    riskAmount: 100,
    rMultiple: pnl / 100,
    riskIsEstimated: false,
    ...overrides,
  };
}

beforeAll(() => {
  installDomStubs();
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
  h.barChartProps.length = 0;

  const { useAccountStore } = await import("@/store/useAccountStore");
  const { useTradeStore } = await import("@/store/useTradeStore");
  const { usePreferenceStore } = await import("@/store/usePreferenceStore");
  usePreferenceStore.setState({
    preferences: { timezone: "Asia/Ho_Chi_Minh", baseCurrency: "USD", privacyMode: false } as never,
    prefsLoaded: true,
  });
  useAccountStore.setState({ accounts: [MOCK_ACCOUNT], activeAccountId: MOCK_ACCOUNT.id });
  useTradeStore.setState({
    trades: [],
    isLoading: false,
    isLoadingMore: false,
    loadError: null,
    isFullyLoaded: true,
    loadedAccountId: MOCK_ACCOUNT.id,
  });
});

describe("Analytics Clean Edge & Day-of-Week cards", () => {
  it("renders Clean Edge comparison with Actual vs Without Mistakes and mistake delta badge", async () => {
    const { useTradeStore } = await import("@/store/useTradeStore");
    useTradeStore.setState({
      trades: [
        makeTrade({ id: "t1", pnl: 600, mistake: "None", date: "2026-12-15T19:00:00-05:00" }), // Mon trading day
        makeTrade({ id: "t2", pnl: -250, mistake: "FOMO", date: "2026-12-15T21:00:00-05:00" }), // Tue trading day
      ],
    });

    const { default: AnalyticsPage } = await import("@/app/[locale]/analytics/page");
    render(<AnalyticsPage />);

    const card = screen.getByTestId("clean-edge-card");
    expect(card).toHaveTextContent("Analytics.clean_edge_title");
    expect(card).toHaveTextContent("+$350.00");
    expect(card).toHaveTextContent("+$600.00");
    expect(card).toHaveTextContent("Analytics.clean_edge_impact");
    expect(card).toHaveTextContent("-$250.00");
  });

  it("renders calm empty note when there are zero mistake-tagged trades", async () => {
    const { useTradeStore } = await import("@/store/useTradeStore");
    useTradeStore.setState({
      trades: [
        makeTrade({ id: "t1", pnl: 400, mistake: "None" }),
        makeTrade({ id: "t2", pnl: -100, mistake: "Unrated" }),
      ],
    });

    const { default: AnalyticsPage } = await import("@/app/[locale]/analytics/page");
    render(<AnalyticsPage />);

    const card = screen.getByTestId("clean-edge-card");
    expect(card).toHaveTextContent("Analytics.clean_edge_no_mistakes");
    expect(card).not.toHaveTextContent("Analytics.clean_edge_impact");
  });

  it("shows Mon-Fri by default in Day-of-Week chart and adds Sat/Sun only when weekend trades exist", async () => {
    const { useTradeStore } = await import("@/store/useTradeStore");
    // Only weekday trade: 2026-12-14T19:00:00-05:00 is before the 20:00 reset -> trading day 2026-12-14 (Mon)
    useTradeStore.setState({
      trades: [makeTrade({ id: "t1", pnl: 300, date: "2026-12-14T19:00:00-05:00" })],
    });

    const { default: AnalyticsPage } = await import("@/app/[locale]/analytics/page");
    const { unmount } = render(<AnalyticsPage />);

    const weekdayCard = screen.getByTestId("weekday-performance-card");
    expect(weekdayCard).toHaveTextContent("Analytics.weekday_title");
    const chartEl = weekdayCard.querySelector('[data-testid="recharts-barchart"]')!;
    const weekdayPoints = JSON.parse(chartEl.getAttribute("data-points") || "[]");
    expect(weekdayPoints.map((p: { dayKey: string }) => p.dayKey)).toEqual(["mon", "tue", "wed", "thu", "fri"]);
    expect(weekdayPoints[0]).toMatchObject({ dayKey: "mon", netPnl: 300, tradeCount: 1 });
    unmount();

    // Now add a Saturday trade -> Sat appears while Sun stays hidden
    useTradeStore.setState({
      trades: [
        makeTrade({ id: "t1", pnl: 300, date: "2026-12-14T19:00:00-05:00" }),
        makeTrade({ id: "sat", pnl: -120, date: "2026-12-18T21:00:00-05:00" }), // Sat trading day
      ],
    });

    render(<AnalyticsPage />);
    const weekdayCard2 = screen.getByTestId("weekday-performance-card");
    const chartEl2 = weekdayCard2.querySelector('[data-testid="recharts-barchart"]')!;
    const withSatPoints = JSON.parse(chartEl2.getAttribute("data-points") || "[]");
    expect(withSatPoints.map((p: { dayKey: string }) => p.dayKey)).toEqual(["mon", "tue", "wed", "thu", "fri", "sat"]);
    expect(withSatPoints[5]).toMatchObject({ dayKey: "sat", netPnl: -120, tradeCount: 1 });
  });

  it("masks Clean Edge money values in Privacy Mode and hides cards on Simulator tab", async () => {
    const { useTradeStore } = await import("@/store/useTradeStore");
    const { usePreferenceStore } = await import("@/store/usePreferenceStore");
    usePreferenceStore.setState({
      preferences: { timezone: "UTC", baseCurrency: "USD", privacyMode: true } as never,
      prefsLoaded: true,
    });
    useTradeStore.setState({
      trades: [
        makeTrade({ id: "t1", pnl: 500, mistake: "None" }),
        makeTrade({ id: "t2", pnl: -200, mistake: "FOMO" }),
      ],
    });

    const { default: AnalyticsPage } = await import("@/app/[locale]/analytics/page");
    render(<AnalyticsPage />);

    const card = screen.getByTestId("clean-edge-card");
    expect(card).toHaveTextContent(PRIVACY_MASK);
    expect(card).not.toHaveTextContent("$300");
    expect(card).not.toHaveTextContent("$500");

    // Switch to Simulator tab -> both cards hidden
    fireEvent.click(screen.getByRole("tab", { name: /Analytics\.tab_simulator/ }));
    expect(screen.queryByTestId("clean-edge-card")).toBeNull();
    expect(screen.queryByTestId("weekday-performance-card")).toBeNull();
  });
});
