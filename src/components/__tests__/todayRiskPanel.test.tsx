// @vitest-environment jsdom
/** T01 (AC2): today block on the dashboard: PnL, Hard Stop distance, daily bullets, 4 banners. */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { installDomStubs } from "@/test-utils/componentMocks";
import { memoryStorage, createSupabaseMock } from "@/store/__tests__/storeTestHarness";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { useAccountStore, type Account } from "@/store/useAccountStore";
import { useTradeStore, type Trade } from "@/store/useTradeStore";
import { TodayRiskPanel } from "@/components/TodayRiskPanel";
import Dashboard from "@/app/[locale]/page";

vi.mock("@/lib/supabase", async () => {
  const { createSupabaseMock: make } = await import("@/store/__tests__/storeTestHarness");
  return { supabase: make().client };
});
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("@/components/TradesLoadBanner", () => ({ TradesLoadBanner: () => null }));

// $500 daily limit, 1R = $100 fixed, so each 100 of buffer is one bullet.
const ACC = {
  id: "acc-1",
  name: "Mine",
  type: "Personal",
  initialBalance: 50_000,
  rules: { trailingMaxDrawdown: 2000, maxDailyLoss: 500, maxDailyLossType: "$", defaultRiskType: "$", defaultRiskValue: 100 },
} as unknown as Account;

const NOW = new Date("2026-03-11T12:00:00Z");

/** `pnls` in chronological order, one minute apart, all today. */
function trades(...pnls: number[]): Trade[] {
  return pnls.map((pnl, i) => ({
    id: `t-${i}`,
    accountId: "acc-1",
    pnl,
    riskAmount: 100,
    date: new Date(NOW.getTime() - (pnls.length - i) * 60_000).toISOString(),
  })) as Trade[];
}

const panel = (list: Trade[], account: Account = ACC) =>
  render(<TodayRiskPanel account={account} trades={list} viewUnit="USD" />);
const text = () => document.body.textContent ?? "";
const BANNERS = ["hard_stop_breached_title", "warning_loss_title", "max_trades_reached_title", "cool_down_title", "high_freq_title"];
const banners = () => BANNERS.filter((k) => text().includes(`Cockpit.${k}`));

beforeAll(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  createSupabaseMock();
  installDomStubs();
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  usePreferenceStore.setState({ preferences: { timezone: "UTC" } as never, prefsLoaded: true });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("TodayRiskPanel", () => {
  it("limit reached stays reached after a winning trade; today PnL stays net", () => {
    panel(trades(-1150, 300), { ...ACC, rules: { ...ACC.rules, maxDailyLoss: 1100 } });
    expect(screen.getByTestId("today-pnl").textContent).toBe("-$850");
    expect(screen.getByTestId("hard-stop-distance").textContent).toBe("$0");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
    expect(text()).toContain("Cockpit.limit_reached");
    expect(text()).not.toContain("Cockpit.percent_used");
  });

  it("ok: today PnL, distance, % used, bar and daily bullets, no banner; older trades ignored", () => {
    const old = { ...trades(-400)[0], id: "old", date: "2026-03-01T12:00:00Z" };
    panel([...trades(-100), old]);
    expect(screen.getByTestId("today-pnl").textContent).toBe("-$100");
    expect(screen.getByTestId("hard-stop-distance").textContent).toBe("$400");
    expect(text()).toContain("Cockpit.percent_used");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "20");
    expect(screen.getByTestId("daily-bullets").textContent).toBe("Cockpit.daily_bulletsCockpit.bullets_avail");
    expect(banners()).toEqual([]);
  });

  it("warn: 80% of the limit used", () => {
    panel(trades(-400));
    expect(banners()).toEqual(["warning_loss_title"]);
  });

  // 1R = $100: loss 0 / 100 / 300 / 400 / 500 leaves 5 / 4 / 2 / 1 / 0 bullets.
  it.each([
    [0, "text-emerald-400"],
    [-100, "text-amber-400"],
    [-300, "text-amber-400"],
    [-400, "text-rose-400"],
    [-500, "text-rose-400"],
  ])("colours daily bullets (today pnl %i: %s)", (pnl, cls) => {
    panel(trades(pnl));
    expect(screen.getByTestId("daily-bullets").lastElementChild).toHaveClass(cls);
  });

  it("breach wins over the other banners", () => {
    panel(trades(-300, -300));
    expect(banners()).toEqual(["hard_stop_breached_title"]);
    expect(screen.getByTestId("hard-stop-distance").textContent).toBe("$0");
  });

  it("2 consecutive losses (the two latest trades)", () => {
    panel(trades(50, -10, -10));
    expect(banners()).toEqual(["cool_down_title"]);
  });

  it("5+ trades today", () => {
    panel(trades(10, 10, 10, 10, 10));
    expect(banners()).toEqual(["high_freq_title"]);
  });

  it("no daily limit: says so, no bar, no daily bullets", () => {
    panel(trades(-100), { ...ACC, rules: { ...ACC.rules, maxDailyLoss: undefined } } as Account);
    expect(text()).toContain("Cockpit.no_daily_limit");
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByTestId("daily-bullets")).toBeNull();
  });

  it("R view sums rated trades and converts hard-stop distance to R", () => {
    render(<TodayRiskPanel account={ACC} trades={trades(150)} viewUnit="R" />);
    expect(screen.getByTestId("today-pnl").textContent).toBe("+1.50R");
    // Daily limit $500, lossToday 0 => buffer $500 / $100 1R = 5.00R
    expect(screen.getByTestId("hard-stop-distance").textContent).toBe("5.00R");
  });

  it("shows multiple discipline banners simultaneously when not breached", () => {
    // 5 trades, last 2 losses, net loss -$400 (80% of $500 limit -> warn + cool-down + high_freq)
    panel(trades(10, 10, -20, -200, -200));
    expect(banners()).toEqual(["warning_loss_title", "cool_down_title", "high_freq_title"]);
  });

  it("shows warn + max_trades_reached + cool_down simultaneously when maxTradesPerDay is set", () => {
    const capped = { ...ACC, rules: { ...ACC.rules, maxTradesPerDay: 2 } } as Account;
    panel(trades(-200, -200), capped);
    expect(banners()).toEqual(["warning_loss_title", "max_trades_reached_title", "cool_down_title"]);
  });

  it("renders reset countdown pill when tradingDay is ready and hides when not loaded", () => {
    panel(trades(-100));
    const pill = screen.getByTestId("reset-countdown");
    expect(pill.textContent).toContain("Cockpit.reset_countdown");
    expect(pill).toHaveAttribute("title", "UTC");
  });

  it("tz null (preferences not loaded): renders, PnL is a dash, no day-based banner or countdown", () => {
    usePreferenceStore.setState({ preferences: null as never, prefsLoaded: false });
    panel(trades(10, 10, 10, -1, -1));
    expect(screen.getByTestId("today-pnl").textContent).toBe("—");
    expect(screen.queryByTestId("reset-countdown")).toBeNull();
    expect(banners()).toEqual([]);
  });
});

describe("TodayRiskPanel edge line", () => {
  /** `days` earlier days, each with these pnls one minute apart from `hour`:00 UTC. */
  const past = (days: number, hour: number, ...pnls: number[]) =>
    Array.from({ length: days }, (_, d) =>
      pnls.map((pnl, i) => ({
        id: `p-${d}-${i}`,
        accountId: "acc-1",
        pnl,
        riskAmount: 100,
        date: new Date(Date.UTC(2026, 1, d + 1, hour, i)).toISOString(),
      })),
    ).flat() as Trade[];
  const nudge = () => screen.queryByTestId("edge-nudge")?.textContent ?? null;
  const tail = (hour: number) => past(10, hour, 10, 10, 10, -50);

  it("3 trades today, losing from trade 4: warns about the next trade", () => {
    panel([...tail(3), ...trades(10, 10, 10)]);
    expect(nudge()).toBe("Cockpit.edge_next_trade");
  });

  it("1 trade today: nothing", () => {
    panel([...tail(3), ...trades(10)]);
    expect(nudge()).toBeNull();
  });

  it("the worst hour is now: warns about the hour", () => {
    panel(past(10, 12, -20));
    expect(nudge()).toBe("Cockpit.edge_hour");
  });

  it("too little history: nothing", () => {
    panel(past(9, 12, -20));
    expect(nudge()).toBeNull();
  });

  it("trade number wins over the hour", () => {
    panel([...tail(12), ...trades(10, 10, 10)]);
    expect(nudge()).toBe("Cockpit.edge_next_trade");
  });
});

describe("dashboard", () => {
  beforeEach(() => {
    useAccountStore.setState({ accounts: [ACC], activeAccountId: "acc-1" });
    useTradeStore.setState({ trades: trades(-100) });
  });

  const PROP = { ...ACC, type: "Evaluation" } as Account;
  const CONSISTENT = { ...PROP, rules: { ...PROP.rules, consistencyPercent: 40 } } as Account;

  it.each([
    ["personal", ACC],
    ["prop", PROP],
    ["prop with consistency rule", CONSISTENT],
  ])("%s: today block sits inside the drawdown card", (_name, account) => {
    useAccountStore.setState({ accounts: [account] });
    render(<Dashboard />);
    const card = screen.getByTestId("drawdown-card");
    expect(card).toContainElement(screen.getByTestId("today-risk-panel"));
    expect(card.textContent).toContain("Dashboard.current_drawdown");
    expect(text().includes("Dashboard.consistency_rule")).toBe(account === CONSISTENT);
    expect(card.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it("tz null: card and today block render, drawdown numbers are a spinner", () => {
    usePreferenceStore.setState({ preferences: null as never, prefsLoaded: false });
    render(<Dashboard />);
    const card = screen.getByTestId("drawdown-card");
    expect(card).toContainElement(screen.getByTestId("today-risk-panel"));
    expect(card.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(card.textContent).not.toContain("Dashboard.current_drawdown");
  });

  it("labels the drawdown bullets apart from the daily-loss bullets", () => {
    render(<Dashboard />);
    expect(screen.getByTestId("daily-bullets").textContent).toContain("Cockpit.daily_bullets");
    expect(text()).toContain("Dashboard.drawdown_bullets");
  });
});

describe("TodayRiskPanel Bulenox 15:59 CT cutoff badge", () => {
  const BULENOX = {
    ...ACC,
    name: "Bulenox 50K",
    type: "Bulenox - Funded",
    rules: { ...ACC.rules, payoutProgram: "bulenox_master", resetTime: "17:00", resetTz: "America/Chicago" },
  } as Account;
  const VEST = {
    ...ACC,
    name: "Vest 25K",
    type: "Vest - Funded",
    rules: { ...ACC.rules, payoutProgram: "vest_funded", resetTime: "18:00", resetTz: "America/New_York" },
  } as Account;

  it("shows neutral hours+minutes badge for Bulenox when 60-120m before 15:59 CT", () => {
    // Wed 2026-01-14 14:30 CST = 20:30Z -> 89m left (1h 29m)
    vi.setSystemTime(new Date("2026-01-14T20:30:00Z"));
    panel([], BULENOX);
    const badge = screen.getByTestId("bulenox-flat-countdown");
    expect(badge.textContent).toContain("Cockpit.bulenox_flat_hours");
    expect(badge.className).not.toContain("text-amber-300");
  });

  it("shows amber minutes badge for Bulenox when <= 30m before 15:59 CT (CDT summer)", () => {
    // Wed 2026-07-15 15:30 CDT = 20:30Z -> 29m left
    vi.setSystemTime(new Date("2026-07-15T20:30:00Z"));
    panel([], BULENOX);
    const badge = screen.getByTestId("bulenox-flat-countdown");
    expect(badge.textContent).toContain("Cockpit.bulenox_flat_minutes");
    expect(badge.className).toContain("text-amber-300");
  });

  it("hides badge earlier in the day, after 15:59 CT, on weekends, and for Vest accounts", () => {
    // > 120m away (13:00 CST = 19:00Z)
    vi.setSystemTime(new Date("2026-01-14T19:00:00Z"));
    const view = panel([], BULENOX);
    expect(screen.queryByTestId("bulenox-flat-countdown")).toBeNull();
    view.unmount();

    // After 15:59 CT (16:05 CST = 22:05Z)
    vi.setSystemTime(new Date("2026-01-14T22:05:00Z"));
    const after = panel([], BULENOX);
    expect(screen.queryByTestId("bulenox-flat-countdown")).toBeNull();
    after.unmount();

    // Weekend (Sat 15:30 CST = 21:30Z)
    vi.setSystemTime(new Date("2026-01-17T21:30:00Z"));
    const wknd = panel([], BULENOX);
    expect(screen.queryByTestId("bulenox-flat-countdown")).toBeNull();
    wknd.unmount();

    // Vest account during the 29m window
    vi.setSystemTime(new Date("2026-01-14T21:30:00Z"));
    panel([], VEST);
    expect(screen.queryByTestId("bulenox-flat-countdown")).toBeNull();
  });
});

describe("TodayRiskPanel Daily Profit Target strip", () => {
  const WITH_TARGET = {
    ...ACC,
    rules: { ...ACC.rules, dailyProfitTarget: 500, dailyProfitTargetType: "$" as const },
  } as Account;

  it("renders nothing when dailyProfitTarget is unset", () => {
    panel(trades(300));
    expect(screen.queryByTestId("daily-profit-target-strip")).toBeNull();
  });

  it("renders emerald progress bar when below target (clamped at 0% on negative PnL)", () => {
    const view = panel(trades(250), WITH_TARGET);
    const strip = screen.getByTestId("daily-profit-target-strip");
    expect(strip.textContent).toContain("Cockpit.daily_profit_target_progress");
    const bar = screen.getByTestId("daily-profit-target-bar");
    expect(bar).toHaveAttribute("aria-valuenow", "50");
    view.unmount();

    panel(trades(-100), WITH_TARGET);
    expect(screen.getByTestId("daily-profit-target-bar")).toHaveAttribute("aria-valuenow", "0");
  });

  it("renders calm emerald reached badge when today PnL >= target", () => {
    panel(trades(500), WITH_TARGET);
    const strip = screen.getByTestId("daily-profit-target-strip");
    expect(strip.textContent).toContain("Cockpit.daily_profit_target_reached");
    expect(strip.className).toContain("emerald");
    expect(screen.queryByTestId("daily-profit-target-bar")).toBeNull();
  });
});
