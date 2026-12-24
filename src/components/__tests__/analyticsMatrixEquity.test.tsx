// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { render, screen } from "@testing-library/react";
import type React from "react";
import { installDomStubs } from "@/test-utils/componentMocks";
import { PRIVACY_MASK } from "@/lib/format";
import { UNRATED } from "@/lib/psychology";
import type { Account } from "@/store/useAccountStore";
import type { Trade } from "@/store/useTradeStore";

const h = vi.hoisted(() => ({
  searchParams: new URLSearchParams(),
  replace: vi.fn(),
  push: vi.fn(),
  pathname: "/analytics",
  tooltipContents: [] as Array<(props: unknown) => React.ReactNode>,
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
vi.mock("recharts", async () => {
  const React = await import("react");
  const filterSvgDefs = (children: React.ReactNode) =>
    React.Children.toArray(children).filter(
      (child) => !(React.isValidElement(child) && child.type === "defs"),
    );
  const Stub = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  const Empty = () => null;
  const AreaChart = ({ data, children }: { data?: unknown[]; children?: React.ReactNode }) => (
    <div data-testid="recharts-areachart" data-points={JSON.stringify(data ?? [])}>
      {filterSvgDefs(children)}
    </div>
  );
  const ComposedChart = ({ data, children }: { data?: unknown[]; children?: React.ReactNode }) => (
    <div data-testid="recharts-composedchart" data-points={JSON.stringify(data ?? [])}>
      {filterSvgDefs(children)}
    </div>
  );
  const Area = ({ dataKey, stroke, name }: { dataKey?: string; stroke?: string; name?: string }) => (
    <span data-testid={`recharts-area-${dataKey}`} data-stroke={stroke} data-name={name} />
  );
  const Line = ({
    dataKey,
    stroke,
    strokeDasharray,
    dot,
    name,
  }: {
    dataKey?: string;
    stroke?: string;
    strokeDasharray?: string;
    dot?: boolean | object;
    name?: string;
  }) => (
    <span
      data-testid={`recharts-line-${dataKey}`}
      data-stroke={stroke}
      data-dasharray={strokeDasharray ?? ""}
      data-dot={String(dot)}
      data-name={name}
    />
  );
  const Legend = () => <span data-testid="recharts-legend" />;
  const Tooltip = ({ content }: { content?: (props: unknown) => React.ReactNode }) => {
    if (typeof content === "function") {
      h.tooltipContents.push(content);
    }
    return null;
  };
  return {
    ResponsiveContainer: Stub,
    AreaChart,
    Area,
    BarChart: Stub,
    Bar: Empty,
    Cell: Empty,
    ComposedChart,
    Line,
    Legend,
    XAxis: Empty,
    YAxis: Empty,
    CartesianGrid: Empty,
    ReferenceLine: Empty,
    Tooltip,
  };
});
vi.mock("@/components/AICoachModal", () => ({
  AICoachModal: () => null,
}));

const MOCK_ACCOUNT: Account = {
  id: "acc-1",
  name: "Topstep 50K",
  type: "Topstep - Challenge",
  initialBalance: 50000,
  rules: {
    trailingMaxDrawdown: 2000,
  },
};

function makeTrade(overrides: Partial<Trade> = {}): Trade {
  const pnl = overrides.pnl ?? 100;
  return {
    id: "t-1",
    accountId: "acc-1",
    asset: "MNQ",
    lotSize: 1,
    pnl,
    result: overrides.result ?? (pnl > 0 ? "Win" : pnl < 0 ? "Loss" : "Break Even"),
    setup: UNRATED,
    confluences: [],
    emotion: "Calm",
    mistake: "None",
    notes: "",
    date: "2026-12-14T15:00:00Z",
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
  h.tooltipContents.length = 0;

  const { useAccountStore } = await import("@/store/useAccountStore");
  const { useTradeStore } = await import("@/store/useTradeStore");
  const { usePreferenceStore } = await import("@/store/usePreferenceStore");
  usePreferenceStore.setState({
    preferences: { timezone: "UTC", baseCurrency: "USD", privacyMode: false } as never,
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

describe("Analytics 4-Quadrant Execution Matrix & Dual Equity Curve", () => {
  it("renders all 4 quadrants, amber lucky-mistake highlight, unrated note, and dashed clean equity line when mistakes exist", async () => {
    const { useTradeStore } = await import("@/store/useTradeStore");
    useTradeStore.setState({
      trades: [
        makeTrade({ id: "dw1", pnl: 500, mistake: "None", date: "2026-12-14T10:00:00Z" }),
        makeTrade({ id: "dl1", pnl: -150, mistake: "None", date: "2026-12-14T11:00:00Z" }),
        makeTrade({ id: "ml1", pnl: -350, mistake: "FOMO", date: "2026-12-15T10:00:00Z" }),
        makeTrade({ id: "mw1", pnl: 420, mistake: "Overleveraged", date: "2026-12-16T10:00:00Z" }),
        makeTrade({ id: "u1", pnl: 200, mistake: UNRATED, date: "2026-12-17T10:00:00Z" }),
      ],
    });

    const { default: AnalyticsPage } = await import("@/app/[locale]/analytics/page");
    render(<AnalyticsPage />);

    const matrix = screen.getByTestId("execution-matrix-card");
    expect(matrix).toHaveTextContent("Analytics.matrix_title");

    expect(screen.getByTestId("matrix-quadrant-disciplined-win")).toHaveTextContent("+$500.00");
    expect(screen.getByTestId("matrix-quadrant-disciplined-loss")).toHaveTextContent("-$150.00");
    expect(screen.getByTestId("matrix-quadrant-mistake-loss")).toHaveTextContent("-$350.00");

    const lucky = screen.getByTestId("matrix-quadrant-mistake-win");
    expect(lucky).toHaveAttribute("data-warning", "true");
    expect(lucky.className).toContain("amber");
    expect(lucky).toHaveTextContent("+$420.00");
    expect(lucky).toHaveTextContent("Analytics.matrix_mistake_win_badge");

    expect(screen.getByTestId("execution-matrix-unrated-note")).toHaveTextContent(
      "Analytics.matrix_unrated_note",
    );

    // Equity chart uses ComposedChart with solid emerald Area + dashed sky cleanBalance Line + Legend
    const equityBox = screen.getByTestId("equity-chart-container");
    expect(equityBox.querySelector('[data-testid="recharts-composedchart"]')).not.toBeNull();
    expect(equityBox.querySelector('[data-testid="recharts-areachart"]')).toBeNull();
    expect(equityBox.querySelector('[data-testid="recharts-area-balance"]')).toHaveAttribute("data-stroke", "#10b981");

    const cleanLine = equityBox.querySelector('[data-testid="recharts-line-cleanBalance"]');
    expect(cleanLine).not.toBeNull();
    expect(cleanLine).toHaveAttribute("data-stroke", "#38bdf8");
    expect(cleanLine).toHaveAttribute("data-dasharray", "6 4");
    expect(cleanLine).toHaveAttribute("data-dot", "false");
    expect(equityBox.querySelector('[data-testid="recharts-legend"]')).not.toBeNull();

    // Verify dual tooltip renders formatted actual, clean, and gap money values
    expect(h.tooltipContents.length).toBeGreaterThan(0);
    const tipNode = h.tooltipContents[0]({
      active: true,
      label: "Dec 15 10:00",
      payload: [{ payload: { balance: 50000, cleanBalance: 50350, gap: -350 } }],
    });
    const { container: tipContainer } = render(<>{tipNode}</>);
    expect(tipContainer).toHaveTextContent("$50,000");
    expect(tipContainer).toHaveTextContent("$50,350");
    expect(tipContainer).toHaveTextContent("-$350");
  });

  it("keeps the single emerald AreaChart (no dashed clean line) and neutral lucky cell when there are zero mistakes", async () => {
    const { useTradeStore } = await import("@/store/useTradeStore");
    useTradeStore.setState({
      trades: [
        makeTrade({ id: "t1", pnl: 400, mistake: "None", date: "2026-12-14T10:00:00Z" }),
        makeTrade({ id: "t2", pnl: -100, mistake: "None", date: "2026-12-15T10:00:00Z" }),
      ],
    });

    const { default: AnalyticsPage } = await import("@/app/[locale]/analytics/page");
    render(<AnalyticsPage />);

    const lucky = screen.getByTestId("matrix-quadrant-mistake-win");
    expect(lucky).toHaveAttribute("data-warning", "false");
    expect(lucky).not.toHaveTextContent("Analytics.matrix_mistake_win_badge");
    expect(screen.queryByTestId("execution-matrix-unrated-note")).toBeNull();

    const equityBox = screen.getByTestId("equity-chart-container");
    expect(equityBox.querySelector('[data-testid="recharts-areachart"]')).not.toBeNull();
    expect(equityBox.querySelector('[data-testid="recharts-composedchart"]')).toBeNull();
    expect(equityBox.querySelector('[data-testid="recharts-line-cleanBalance"]')).toBeNull();
  });

  it("masks all monetary values in Execution Matrix and dual Equity tooltip under Privacy Mode", async () => {
    const { useTradeStore } = await import("@/store/useTradeStore");
    const { usePreferenceStore } = await import("@/store/usePreferenceStore");
    usePreferenceStore.setState({
      preferences: { timezone: "UTC", baseCurrency: "USD", privacyMode: true } as never,
      prefsLoaded: true,
    });
    useTradeStore.setState({
      trades: [
        makeTrade({ id: "t1", pnl: 600, mistake: "None" }),
        makeTrade({ id: "t2", pnl: -250, mistake: "FOMO" }),
      ],
    });

    const { default: AnalyticsPage } = await import("@/app/[locale]/analytics/page");
    render(<AnalyticsPage />);

    const matrix = screen.getByTestId("execution-matrix-card");
    expect(matrix).toHaveTextContent(PRIVACY_MASK);
    expect(matrix).not.toHaveTextContent("$600");
    expect(matrix).not.toHaveTextContent("$250");

    const tipNode = h.tooltipContents[0]({
      active: true,
      label: "Dec 14 15:00",
      payload: [{ payload: { balance: 50350, cleanBalance: 50600, gap: -250 } }],
    });
    const { container: tipContainer } = render(<>{tipNode}</>);
    expect(tipContainer).toHaveTextContent(PRIVACY_MASK);
    expect(tipContainer).not.toHaveTextContent("$50,350");
    expect(tipContainer).not.toHaveTextContent("$50,600");
    expect(tipContainer).not.toHaveTextContent("$250");
  });
});
