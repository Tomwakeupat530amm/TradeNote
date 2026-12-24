// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import { SimulatorWorkspace } from "../components/SimulatorWorkspace";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { useAccountStore } from "@/store/useAccountStore";
import { useTradeStore } from "@/store/useTradeStore";

const charts = vi.hoisted(() => ({ labels: [] as string[][] }));
vi.mock("chart.js", () => ({
  registerables: [],
  Chart: class {
    static register() {}
    destroy() {}
    constructor(_: unknown, config: { data: { labels: string[] } }) { charts.labels.push(config.data.labels); }
  },
}));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key, useLocale: () => "en" }));
vi.mock("@/lib/supabase", () => ({
  supabase: { auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } },
}));

const row = {
  val: 500, eval_rate: 60, payout_rate: 30, bust_rate: 40, timeout_rate: 30,
  eval_avg: 20, eval_min: 5, payout_avg: 40, payout_min: 10, ev: 125,
};

/** Answers the optimizer messages synchronously; Monte Carlo stays pending. */
class FakeWorker {
  listeners = new Set<(e: { data: unknown }) => void>();
  addEventListener(_: string, fn: (e: { data: unknown }) => void) { this.listeners.add(fn); }
  removeEventListener(_: string, fn: (e: { data: unknown }) => void) { this.listeners.delete(fn); }
  terminate() {}
  postMessage({ type, msgId }: { type: string; msgId: string }) {
    const reply = type === "RUN_OPTIMIZER" ? { type: "DONE", results: [row], bestIndex: 0 }
      : type === "GET_STRATIFIED" ? { type: "STRATIFIED_DONE", results: [] } : null;
    if (reply) [...this.listeners].forEach((fn) => fn({ data: { ...reply, msgId } }));
  }
}

const privacy = (privacyMode: boolean) =>
  act(() => usePreferenceStore.setState({ preferences: { privacyMode, timezone: "UTC" } as never }));

describe("risk sweep Privacy Mode", () => {
  it("masks chart labels and both sweep columns, following the toggle", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    useAccountStore.setState({
      accounts: [{ id: "a", name: "A", type: "x", initialBalance: 50000, rules: {} }] as never,
      activeAccountId: "a",
    });
    useTradeStore.setState({
      trades: [], isLoading: false, isLoadingMore: false, loadError: null, isFullyLoaded: true, loadedAccountId: "a",
    });
    privacy(true);
    const view = render(<SimulatorWorkspace />);
    await act(async () => { fireEvent.click(view.getByTestId("simulator-run")); });

    const firstCells = () => ["#optTable", "#optAnalysisTable"].map(
      (id) => view.container.querySelector(`${id} tbody td`)?.textContent,
    );
    expect(charts.labels.at(-1)).toEqual(["••••"]);
    expect(firstCells()).toEqual(["••••", "••••"]);

    privacy(false);
    expect(charts.labels.at(-1)).toEqual(["$500"]);
    expect(firstCells()).toEqual(["$500", "$500"]);
  });
});
