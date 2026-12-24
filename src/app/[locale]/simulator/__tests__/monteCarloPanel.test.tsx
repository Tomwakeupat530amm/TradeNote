// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MonteCarloPanel } from "../components/MonteCarloPanel";
import { runMonteCarloSimulation } from "../monteCarloEngine";
import { usePreferenceStore } from "@/store/usePreferenceStore";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key, useLocale: () => "en" }));
vi.mock("@/lib/supabase", () => ({
  supabase: { auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } },
}));

const output = runMonteCarloSimulation({
  initialBalance: 50000, profitTarget: 3000, maxDrawdown: 2000, ddType: "eod", horizonTrades: 40,
  runs: 100, source: "empirical", historicalPnls: [200, -150, 300],
});
const noop = () => {};

describe("MonteCarloPanel", () => {
  it("renders KPIs and the small-sample warning, masking money in privacy mode", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    usePreferenceStore.setState({ preferences: { privacyMode: true } as never });
    render(
      <MonteCarloPanel output={output} isSimulating={false} runs={1000} onRunsChange={noop} source="empirical"
        onSourceChange={noop} useBlocks={false} onUseBlocksChange={noop} onRunAgain={noop} />,
    );
    expect(screen.getByText("smallSample")).toBeTruthy();
    expect(screen.getByText("ruin")).toBeTruthy();
    expect(screen.getAllByText("••••").length).toBeGreaterThan(0);
  });
});
