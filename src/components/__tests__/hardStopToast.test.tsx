// @vitest-environment jsdom
/** Q1: the daily-loss warning is a toast, driven by the Hard Stop evaluation (once per account, day and level). */
import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import "@/test-utils/componentMocks";
import { evaluateHardStop } from "@/lib/hardStop";

const toast = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn() }));
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("sonner", () => ({ toast }));

const NOW = new Date("2026-03-10T15:00:00Z");

function evaluation(pnl: number, opts: { enforced?: boolean; id?: string; now?: Date } = {}) {
  const id = opts.id ?? "acc-A";
  const now = opts.now ?? NOW;
  return evaluateHardStop({
    trades: [{ accountId: id, pnl, date: now.toISOString() }],
    account: { id, initialBalance: 50000, rules: { enableHardStop: opts.enforced ?? true, maxDailyLoss: 1000, maxDailyLossType: "$" } },
    now,
    tz: "UTC",
    prefsLoaded: true,
  });
}

async function mount(accountId: string, ev: ReturnType<typeof evaluation>, prefsLoaded = true) {
  const { useHardStopToast } = await import("@/hooks/useHardStopToast");
  return renderHook((p) => useHardStopToast(p.accountId, p.ev, p.prefsLoaded), {
    initialProps: { accountId, ev, prefsLoaded },
  });
}

beforeEach(() => {
  vi.resetModules(); // fresh dedupe memory
  toast.error.mockClear();
  toast.warning.mockClear();
});

describe("useHardStopToast", () => {
  it("fires on the first evaluation after preferences load, not before", async () => {
    const h = await mount("acc-A", evaluation(-1000), false);
    expect(toast.error).not.toHaveBeenCalled();
    h.rerender({ accountId: "acc-A", ev: evaluation(-1000), prefsLoaded: true });
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error.mock.calls[0][0]).toBe("HardStop.toastBreach");
  });

  it("warns once, then reports the breach once", async () => {
    const h = await mount("acc-A", evaluation(-100));
    expect(toast.warning).not.toHaveBeenCalled();
    h.rerender({ accountId: "acc-A", ev: evaluation(-800), prefsLoaded: true });
    h.rerender({ accountId: "acc-A", ev: evaluation(-850), prefsLoaded: true });
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(toast.warning.mock.calls[0][0]).toBe("HardStop.toastWarn");
    h.rerender({ accountId: "acc-A", ev: evaluation(-1000), prefsLoaded: true });
    h.rerender({ accountId: "acc-A", ev: evaluation(-1100), prefsLoaded: true });
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("dedupes across remounts, but not across accounts or trading days", async () => {
    (await mount("acc-A", evaluation(-1000))).unmount();
    await mount("acc-A", evaluation(-1000));
    expect(toast.error).toHaveBeenCalledTimes(1);
    await mount("acc-B", evaluation(-1000, { id: "acc-B" }));
    await mount("acc-A", evaluation(-1000, { now: new Date("2026-03-11T15:00:00Z") }));
    expect(toast.error).toHaveBeenCalledTimes(3);
  });

  it("stays silent when Hard Stop is not enforced", async () => {
    await mount("acc-A", evaluation(-1000, { enforced: false }));
    await mount("acc-A", evaluation(-800, { enforced: false }));
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });
});

describe("Header wiring", () => {
  it("calls useHardStopToast()", () => {
    expect(readFileSync("src/components/Header.tsx", "utf8")).toMatch(/^\s*useHardStopToast\(/m);
  });
});
