// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { installDomStubs } from "@/test-utils/componentMocks";
import { memoryStorage, createSupabaseMock } from "@/store/__tests__/storeTestHarness";
import { useAccountStore, type Account } from "@/store/useAccountStore";
import { useTradeStore } from "@/store/useTradeStore";
import { usePayoutStore } from "@/store/usePayoutStore";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { useAuthStore } from "@/store/useAuthStore";
import { PositionCalculatorModal } from "@/components/PositionCalculatorModal";
import { Header } from "@/components/Header";

vi.mock("@/lib/supabase", async () => {
  const { createSupabaseMock: make } = await import("@/store/__tests__/storeTestHarness");
  return { supabase: make().client };
});
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("@/i18n/routing", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  Link: ({ children, href, ...rest }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("@/components/Sidebar", () => ({ Sidebar: () => null }));
vi.mock("@/components/LanguageSwitcher", () => ({ LanguageSwitcher: () => null }));

const VEST_ACC: Account = {
  id: "acc-vest",
  name: "Vest 1-Step $25K",
  type: "Challenge",
  initialBalance: 25000,
  rules: {
    drawdownMode: "Static",
    trailingMaxDrawdown: 2000,
    defaultRiskType: "$",
    defaultRiskValue: 100,
    quickAssets: ["BTC-PERP", "XAU-PERP"],
  },
};

const TOPSTEP_ACC: Account = {
  id: "acc-topstep",
  name: "Topstep $50K",
  type: "Challenge",
  initialBalance: 50000,
  rules: {
    drawdownMode: "End of Day",
    trailingMaxDrawdown: 2000,
    maxPositions: 5,
    defaultRiskType: "$",
    defaultRiskValue: 200,
    quickAssets: ["MNQ", "NQ"],
  },
};

const FTMO_ACC: Account = {
  id: "acc-ftmo",
  name: "FTMO $100K",
  type: "Challenge",
  initialBalance: 100000,
  rules: {
    drawdownMode: "Static",
    trailingMaxDrawdown: 10000,
    defaultRiskType: "$",
    defaultRiskValue: 500,
    quickAssets: ["XAUUSD", "EURUSD"],
  },
};

beforeAll(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  createSupabaseMock();
  installDomStubs();
});

beforeEach(() => {
  useAuthStore.setState({ user: { id: "u-1", email: "trader@example.com" } as never });
  usePreferenceStore.setState({
    preferences: { timezone: "UTC", privacyMode: false } as never,
    prefsLoaded: true,
    fetchPreferences: vi.fn(async () => {}),
  });
  useTradeStore.setState({ trades: [] });
  usePayoutStore.setState({ payouts: [] });
});

describe("PositionCalculatorModal", () => {
  it("auto-selects Perps tab for Vest account, loads 1R + buffer, and warns on weekend leverage & buffer danger", () => {
    useAccountStore.setState({ accounts: [VEST_ACC], activeAccountId: VEST_ACC.id });
    render(<PositionCalculatorModal isOpen onClose={() => {}} />);

    expect(screen.getByTestId("calc-tab-perps")).toHaveAttribute("aria-selected", "true");
    expect((screen.getByTestId("calc-risk-input") as HTMLInputElement).value).toBe("100");
    expect(screen.getByTestId("calc-buffer-remaining")).toHaveTextContent("$2,000");

    // Entry 100000, SL 99000 -> 1% SL, qty = 0.1, notional = $10,000, margin @ 5x = $2,000
    expect(screen.getByTestId("calc-perps-qty")).toHaveTextContent("0.1");
    expect(screen.getByTestId("calc-perps-margin")).toHaveTextContent("$2,000");

    // Switch to metals with leverage 5x (> 3x cap) -> weekend warning
    fireEvent.change(screen.getByTestId("calc-perps-category"), { target: { value: "metals" } });
    expect(screen.getByTestId("calc-weekend-warning")).toBeInTheDocument();

    // Risk 2500 > buffer 2000 -> buffer danger warning
    fireEvent.change(screen.getByTestId("calc-risk-input"), { target: { value: "2500" } });
    expect(screen.getByTestId("calc-buffer-warning")).toBeInTheDocument();
  });

  it("auto-selects Futures tab for Topstep, floors contracts, warns on maxPositions & too-small risk, and invokes onApplySize", () => {
    useAccountStore.setState({ accounts: [TOPSTEP_ACC], activeAccountId: TOPSTEP_ACC.id });
    const onApply = vi.fn();
    const onClose = vi.fn();
    render(<PositionCalculatorModal isOpen onClose={onClose} onApplySize={onApply} />);

    expect(screen.getByTestId("calc-tab-futures")).toHaveAttribute("aria-selected", "true");
    // Default MNQ ($2/pt), 20pt stop = $40/contract, risk $200 -> 5 contracts
    expect(screen.getByTestId("calc-futures-contracts")).toHaveTextContent("5");
    expect(screen.queryByTestId("calc-max-positions-warning")).toBeNull();

    // Increase risk to $300 -> 7 contracts > maxPositions (5)
    fireEvent.change(screen.getByTestId("calc-risk-input"), { target: { value: "300" } });
    expect(screen.getByTestId("calc-futures-contracts")).toHaveTextContent("7");
    expect(screen.getByTestId("calc-max-positions-warning")).toBeInTheDocument();

    // Apply size callback
    fireEvent.click(screen.getByTestId("calc-apply-size"));
    expect(onApply).toHaveBeenCalledWith({ size: 7, riskDollar: 280 });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Switch to NQ ($20/pt) with $100 risk & 20pt stop ($400/contract) -> 0 contracts + red warning
    fireEvent.click(screen.getByTestId("calc-futures-preset-NQ"));
    fireEvent.change(screen.getByTestId("calc-risk-input"), { target: { value: "100" } });
    expect(screen.getByTestId("calc-futures-contracts")).toHaveTextContent("0");
    expect(screen.getByTestId("calc-futures-too-small")).toBeInTheDocument();
  });

  it("auto-selects Forex tab for FTMO, floors to 0.01 lot, and flags < 0.01 lot", () => {
    useAccountStore.setState({ accounts: [FTMO_ACC], activeAccountId: FTMO_ACC.id });
    render(<PositionCalculatorModal isOpen onClose={() => {}} />);

    expect(screen.getByTestId("calc-tab-forex")).toHaveAttribute("aria-selected", "true");
    // Default EURUSD ($10/pip), 20 pips = $200/lot, risk $500 -> 2.50 lots
    expect(screen.getByTestId("calc-forex-lots")).toHaveTextContent("2.50");

    // Tiny risk $1 on 20 pips -> 0.00 lots + warning
    fireEvent.change(screen.getByTestId("calc-risk-input"), { target: { value: "1" } });
    expect(screen.getByTestId("calc-forex-lots")).toHaveTextContent("0.00");
    expect(screen.getByTestId("calc-forex-too-small")).toBeInTheDocument();
  });

  it("opens from Header calculator button next to Privacy Mode", () => {
    useAccountStore.setState({ accounts: [VEST_ACC], activeAccountId: VEST_ACC.id });
    render(<Header />);

    expect(screen.queryByTestId("calc-panel-perps")).toBeNull();
    fireEvent.click(screen.getByTestId("header-calculator-toggle"));
    expect(screen.getByTestId("calc-panel-perps")).toBeInTheDocument();
  });

  it("links Header profile block to /settings with accessible label and title", () => {
    useAccountStore.setState({ accounts: [VEST_ACC], activeAccountId: VEST_ACC.id });
    usePreferenceStore.setState({
      preferences: { timezone: "UTC", privacyMode: false, displayName: "Alex Trader" } as never,
      prefsLoaded: true,
      fetchPreferences: vi.fn(async () => {}),
    });
    render(<Header />);

    const profileLink = screen.getByTestId("header-profile-link");
    expect(profileLink.tagName).toBe("A");
    expect(profileLink).toHaveAttribute("href", "/settings");
    expect(profileLink).toHaveAttribute("aria-label", "Header.tooltip_profile_settings");
    expect(profileLink).toHaveAttribute("title", "Header.tooltip_profile_settings");
    expect(profileLink).toHaveTextContent("Alex Trader");
  });
});
