// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, renderHook } from "@testing-library/react";
import { useOptimizer, type OptimizerParams } from "../useOptimizer";
import { WorkflowViewer } from "../components/WorkflowViewer";
import { ResultsTable } from "../components/ResultsTable";
import { StratifiedTable } from "../components/StratifiedTable";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import en from "../../../../../messages/en.json";

// Real English templates, so a literal "$" left in a message would be caught.
vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: (ns: string) => (key: string, values: Record<string, unknown> = {}) => {
    const text = `${ns}.${key}`.split(".").reduce((node: unknown, k) => (node as Record<string, unknown>)[k], en) as string;
    return text.replace(/\{(\w+)\}/g, (_, name) => String(values[name]));
  },
}));
vi.mock("@/lib/supabase", () => ({
  supabase: { auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } },
}));

const params = {
  bal: 50000, dd: 2000, ddType: "eod", tgtP: 3000, wr: 0.5, rrv: 1.5, ds: 1000, dt: 1500, seed: 1,
} as OptimizerParams;
const biz = { tpd: 8, conc: 2, fee: 100, psize: 2000, minD: 5, pending: 2 };

describe("workflow Privacy Mode", () => {
  it("masks every money amount, and unmasks without re-simulating", () => {
    vi.stubGlobal("Worker", class { terminate() {} });
    const { result } = renderHook(() => useOptimizer());
    const workflow = result.current.renderWorkflow(500, params, biz);
    usePreferenceStore.setState({ preferences: { privacyMode: true } as never });
    const view = () => (
      <WorkflowViewer workflow={workflow} workflowRisk={500} concurrent={2} tpd={8} evalTarget={3000}
        rr={1.5} maxDrawdown={2000} dailyTarget={1500} dailyStop={1000} payoutSize={2000} />
    );
    const { container, rerender } = render(view());
    const masked = container.textContent ?? "";
    expect(masked).toContain("BTN ••••");
    expect(masked).not.toMatch(/\$|\b(500|750|1,000|1,500|2,000|3,000|50,\d{3})\b/);

    usePreferenceStore.setState({ preferences: { privacyMode: false } as never });
    rerender(view());
    expect(container.textContent).toContain("$500");
  });

  it("masks the EV column and the stratified risk combo", () => {
    usePreferenceStore.setState({ preferences: { privacyMode: true } as never });
    const row = {
      val: 500, eval_rate: 60, payout_rate: 30, bust_rate: 40, timeout_rate: 30,
      eval_avg: 20, eval_min: 5, payout_avg: 40, payout_min: 10, ev: 125,
    };
    const { container } = render(
      <>
        <ResultsTable results={[row]} bestIndex={0} selectedRow={0} onRowClick={() => {}} sweepLabel="x" formatSweep={String} />
        <StratifiedTable stratVisible isStratLoading={false} stratRows={[{ p2: 300, sv: 70, pr: 40, at: 12 }]}
          kpiResult={row} onStratDblClick={() => {}} />
      </>,
    );
    expect(container.querySelector("#optTable tbody td:last-child")?.textContent).toBe("••••");
    expect(container.querySelector("#stratTable tbody td")?.textContent).toBe("•••• → ••••");
  });
});
