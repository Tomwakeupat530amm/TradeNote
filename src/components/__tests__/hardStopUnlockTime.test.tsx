// @vitest-environment jsdom
/** The lock banner shows the reset moment in the user's zone, not a trading-day date. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { HardStopBanner } from "@/components/HardStopBanner";
import { evaluateHardStop } from "@/lib/hardStop";
import type { ResetOverride } from "@/lib/tradingDay";
import en from "../../../messages/en.json";
import vi_ from "../../../messages/vi.json";

// Money formatting reads the preference store (and so Supabase); not under test here.
vi.mock("@/lib/useFormat", () => ({ useFormat: () => ({ money: (n: number) => `$${n}` }) }));

const VN = "Asia/Ho_Chi_Minh";
const CHICAGO: ResetOverride = { resetTime: "17:00", resetTz: "America/Chicago" };

function banner(nowIso: string, resetOverride: ResetOverride | null, locale: "vi" | "en" = "vi") {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(nowIso));
  const state = evaluateHardStop({
    trades: [{ accountId: "a", pnl: -150, date: nowIso }],
    account: { id: "a", initialBalance: 50_000, rules: { maxDailyLoss: 100, enableHardStop: true } },
    tz: VN,
    resetOverride,
    now: new Date(nowIso),
  });
  render(
    <NextIntlClientProvider locale={locale} messages={locale === "vi" ? vi_ : en} timeZone={VN}>
      <HardStopBanner state={state} />
    </NextIntlClientProvider>,
  );
  return { state, text: screen.getByTestId("hard-stop-banner").textContent };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("hard stop unlock time", () => {
  it("17:00 Chicago reset, locked Monday 10:00 CT: Monday 17:00 CT in Vietnam time", () => {
    const { state, text } = banner("2026-10-05T15:00:00Z", CHICAGO);
    expect(state.unlocksAt?.toISOString()).toBe("2026-10-05T22:00:00.000Z");
    expect(text).toContain("Mở lại 05:00 thứ Ba");
  });

  it("omits the weekday when the reset is later today in the user's zone", () => {
    // Tuesday 01:00 in Vietnam, still Monday afternoon in Chicago.
    expect(banner("2026-10-05T18:00:00Z", CHICAGO).text).toContain("Mở lại lúc 05:00 (giờ của bạn)");
    cleanup();
    expect(banner("2026-10-05T18:00:00Z", CHICAGO, "en").text).toContain("Unlocks at 05:00 your time");
  });

  it("default 00:00 reset in the user's zone shows 00:00", () => {
    const { state, text } = banner("2026-10-05T15:00:00Z", null);
    expect(state.unlocksAt?.toISOString()).toBe("2026-10-05T17:00:00.000Z");
    expect(text).toContain("Mở lại 00:00 thứ Ba");
  });

  it("follows Chicago across both DST changes", () => {
    // Winter time from 2026-11-01: 17:00 CT is 23:00 UTC, 06:00 in Vietnam.
    const fall = banner("2026-11-01T18:00:00Z", CHICAGO);
    expect(fall.state.unlocksAt?.toISOString()).toBe("2026-11-01T23:00:00.000Z");
    expect(fall.text).toContain("06:00");
    cleanup();
    const spring = banner("2026-03-08T18:00:00Z", CHICAGO);
    expect(spring.state.unlocksAt?.toISOString()).toBe("2026-03-08T22:00:00.000Z");
    expect(spring.text).toContain("05:00");
  });
});
