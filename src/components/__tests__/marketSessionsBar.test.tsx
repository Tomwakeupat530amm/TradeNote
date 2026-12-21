// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createTranslator } from "next-intl";
import { installDomStubs } from "@/test-utils/componentMocks";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { useAccountStore, type Account } from "@/store/useAccountStore";
import { useTradeStore } from "@/store/useTradeStore";
import { usePayoutStore } from "@/store/usePayoutStore";
import { MarketSessionsBar } from "@/components/MarketSessionsBar";
import Dashboard from "@/app/[locale]/page";

const localeState = vi.hoisted(() => ({ current: "en" as "en" | "vi" }));

vi.mock("next-intl", async () => {
  const actual = await vi.importActual<typeof import("next-intl")>("next-intl");
  const fs = await import("node:fs");
  const p = await import("node:path");
  const enMessages = JSON.parse(fs.readFileSync(p.resolve(process.cwd(), "messages/en.json"), "utf8"));
  const viMessages = JSON.parse(fs.readFileSync(p.resolve(process.cwd(), "messages/vi.json"), "utf8"));
  return {
    ...actual,
    useLocale: () => localeState.current,
    useTranslations: (namespace?: string) => {
      const messages = localeState.current === "vi" ? viMessages : enMessages;
      return actual.createTranslator({
        locale: localeState.current,
        messages,
        namespace: namespace as never,
      });
    },
  };
});

const catalogs = {
  en: JSON.parse(readFileSync(path.resolve(process.cwd(), "messages/en.json"), "utf8")),
  vi: JSON.parse(readFileSync(path.resolve(process.cwd(), "messages/vi.json"), "utf8")),
};

vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("sonner", async () => (await import("@/test-utils/componentMocks")).sonnerMock());
vi.mock("@/lib/supabase", async () => {
  const { createSupabaseMock } = await import("@/store/__tests__/storeTestHarness");
  return { supabase: createSupabaseMock().client };
});
vi.mock("@/i18n/routing", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("@/components/TradesLoadBanner", () => ({ TradesLoadBanner: () => null }));

beforeAll(() => {
  installDomStubs();
});

beforeEach(() => {
  localeState.current = "en";
  vi.useFakeTimers();
  // Thursday 2026-01-15 14:30 UTC = 21:30 Asia/Ho_Chi_Minh -> London & New York open
  vi.setSystemTime(new Date("2026-01-15T14:30:00Z"));
  usePreferenceStore.setState({
    preferences: { timezone: "Asia/Ho_Chi_Minh", baseCurrency: "USD", privacyMode: false } as never,
    prefsLoaded: true,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("MarketSessionsBar", () => {
  it("renders 4 session rows, open pill badges, next countdown, timezone, and midnight wrap-around segments in EN", () => {
    render(<MarketSessionsBar />);

    const bar = screen.getByTestId("market-sessions-bar");
    expect(bar).toHaveTextContent("Open Market Sessions");
    expect(bar).toHaveTextContent("Open now:");
    expect(bar).toHaveTextContent("0h");
    expect(bar).toHaveTextContent("6h");
    expect(bar).toHaveTextContent("12h");
    expect(bar).toHaveTextContent("18h");
    expect(bar).toHaveTextContent("24h");

    expect(screen.getByTestId("session-row-sydney")).toHaveAttribute("data-open", "false");
    expect(screen.getByTestId("session-row-tokyo")).toHaveAttribute("data-open", "false");
    expect(screen.getByTestId("session-row-london")).toHaveAttribute("data-open", "true");
    expect(screen.getByTestId("session-row-new_york")).toHaveAttribute("data-open", "true");

    expect(screen.getByTestId("session-open-pill-london")).toHaveTextContent("London");
    expect(screen.getByTestId("session-open-pill-new_york")).toHaveTextContent("New York");
    expect(screen.queryByTestId("session-open-pill-sydney")).toBeNull();

    // New York wraps past midnight in Asia/Ho_Chi_Minh -> 2 segments rendered
    expect(screen.getByTestId("session-segment-new_york-0")).toBeInTheDocument();
    expect(screen.getByTestId("session-segment-new_york-1")).toBeInTheDocument();

    expect(screen.getByTestId("sessions-next-countdown")).toHaveTextContent("Next:");
    expect(screen.getByTestId("sessions-next-countdown")).toHaveTextContent("Sydney");
    expect(screen.getByTestId("sessions-next-countdown")).toHaveTextContent("in 5h 30m");
    expect(screen.getByTestId("sessions-tz-label")).toHaveTextContent("Asia/Ho_Chi_Minh · 21:30");
  });

  it("renders localized Vietnamese labels when locale is vi", () => {
    localeState.current = "vi";
    render(<MarketSessionsBar />);

    const bar = screen.getByTestId("market-sessions-bar");
    expect(bar).toHaveTextContent("Phiên Thị Trường Đang Mở");
    expect(bar).toHaveTextContent("Đang mở:");
    expect(screen.getByTestId("sessions-next-countdown")).toHaveTextContent("Kế tiếp:");
    expect(screen.getByTestId("sessions-next-countdown")).toHaveTextContent("sau 5g 30p");
  });

  it("shows weekend closed badge on Saturday and updates cleanly on 60s tick with interval cleanup on unmount", () => {
    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    vi.setSystemTime(new Date("2026-01-17T12:00:00Z")); // Saturday
    usePreferenceStore.setState({
      preferences: { timezone: "UTC", baseCurrency: "USD", privacyMode: false } as never,
      prefsLoaded: true,
    });

    const { unmount } = render(<MarketSessionsBar />);
    expect(screen.getByTestId("sessions-weekend-badge")).toHaveTextContent("Weekend — Closed");
    expect(screen.getByTestId("sessions-tz-label")).toHaveTextContent("UTC · 12:00");

    // Advance 60s -> clock ticks to 12:01
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByTestId("sessions-tz-label")).toHaveTextContent("UTC · 12:01");

    unmount();
    expect(clearSpy).toHaveBeenCalled();
    clearSpy.mockRestore();
  });

  it("keeps Dashboard drawdown-card strictly ABOVE MarketSessionsBar", () => {
    const acc: Account = {
      id: "acc-1",
      name: "Topstep 50K",
      type: "Topstep - Challenge",
      initialBalance: 50000,
      rules: {
        drawdownMode: "End of Day",
        trailingMaxDrawdown: 2000,
        profitTarget: 3000,
        maxDailyLoss: 500,
        maxDailyLossType: "$",
      },
    };
    useAccountStore.setState({ accounts: [acc], activeAccountId: acc.id });
    useTradeStore.setState({ trades: [] });
    usePayoutStore.setState({ payouts: [] });

    render(<Dashboard />);

    const drawdownCard = screen.getByTestId("drawdown-card");
    const overviewSection = screen.getByTestId("overview-metrics-section");
    const sessionsBar = screen.getByTestId("market-sessions-bar");

    expect(Boolean(drawdownCard.compareDocumentPosition(sessionsBar) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(Boolean(overviewSection.compareDocumentPosition(sessionsBar) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  });

  it("has valid EN and VI Dashboard session catalog keys via createTranslator", () => {
    for (const [loc, messages] of [
      ["en", catalogs.en],
      ["vi", catalogs.vi],
    ] as const) {
      const t = createTranslator({ locale: loc, messages, namespace: "Dashboard" });
      expect(t("sessions_title").length).toBeGreaterThan(0);
      expect(t("sessions_in_hours_minutes", { hours: 2, minutes: 15 })).not.toContain("{hours}");
    }
  });
});
