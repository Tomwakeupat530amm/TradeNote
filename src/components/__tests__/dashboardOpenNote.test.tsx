// @vitest-environment jsdom
/** The "open trades are not counted" line shows only where the firm counts open P&L. */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { render, screen } from "@testing-library/react";
import { installDomStubs } from "@/test-utils/componentMocks";
import { memoryStorage, createSupabaseMock } from "@/store/__tests__/storeTestHarness";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { useAccountStore, type Account } from "@/store/useAccountStore";
import Dashboard from "@/app/[locale]/page";

vi.mock("@/lib/supabase", async () => {
  const { createSupabaseMock: make } = await import("@/store/__tests__/storeTestHarness");
  return { supabase: make().client };
});
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("@/components/TradesLoadBanner", () => ({ TradesLoadBanner: () => null }));

beforeAll(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  createSupabaseMock();
  installDomStubs();
  usePreferenceStore.setState({ preferences: { timezone: "UTC" } as never, prefsLoaded: true });
});

describe("open trades note", () => {
  it.each([
    ["Vest - Challenge", "Static", true],
    ["Topstep - Challenge", "Intraday", true],
    ["FTMO - Challenge", "Static", false],
    ["Topstep - Challenge", "End of Day", false],
  ])("%s, %s", (type, drawdownMode, shown) => {
    const account = { id: "a", name: "Mine", type, initialBalance: 50_000, rules: { trailingMaxDrawdown: 2000, drawdownMode } };
    useAccountStore.setState({ accounts: [account as unknown as Account], activeAccountId: "a" });
    render(<Dashboard />);
    expect(screen.queryByTestId("drawdown-open-note") !== null).toBe(shown);
  });
});
