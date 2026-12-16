// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type React from "react";
import { installDomStubs } from "@/test-utils/componentMocks";
import type { Account } from "@/store/useAccountStore";

const nav = vi.hoisted(() => ({
  pathname: "/analytics",
  searchParams: new URLSearchParams(),
  redirect: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => nav.searchParams,
}));
vi.mock("@/i18n/routing", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
  redirect: nav.redirect,
  Link: ({ href, children, ...rest }: { href: string | { pathname: string }; children: React.ReactNode; [key: string]: unknown }) => (
    <a href={typeof href === "string" ? href : href.pathname} {...rest}>{children}</a>
  ),
}));
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("sonner", async () => (await import("@/test-utils/componentMocks")).sonnerMock());
vi.mock("@/components/QuickLogTradeModal", () => ({ QuickLogTradeModal: () => null }));
vi.mock("@/components/LanguageSwitcher", () => ({ LanguageSwitcher: () => null }));
vi.mock("@/hooks/useEstimatedRiskCounts", () => ({ useEstimatedRiskCounts: () => ({}) }));
vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      getSession: async () => ({ data: { session: null }, error: null }),
    },
  },
}));

const MOCK_ACCOUNT: Account = {
  id: "acc-1",
  name: "Topstep 50K",
  type: "Topstep - Challenge",
  initialBalance: 50000,
  rules: {
    profitTarget: 3000,
    maxPositions: 5,
    consistencyPercent: 50,
    trailingMaxDrawdown: 2000,
    drawdownMode: "End of Day",
    maxDailyLoss: 1000,
    maxDailyLossType: "$",
  },
};

beforeAll(() => {
  installDomStubs();
});

beforeEach(async () => {
  vi.clearAllMocks();
  nav.pathname = "/analytics";
  nav.searchParams = new URLSearchParams();

  const { useAuthStore } = await import("@/store/useAuthStore");
  const { useAccountStore } = await import("@/store/useAccountStore");
  const { usePreferenceStore } = await import("@/store/usePreferenceStore");
  useAuthStore.setState({ user: { id: "u1", email: "a@b.c" } as never, signOut: vi.fn() } as never);
  useAccountStore.setState({ accounts: [MOCK_ACCOUNT], activeAccountId: MOCK_ACCOUNT.id });
  usePreferenceStore.setState({ preferences: { timezone: "UTC", currency: "USD" } as never, prefsLoaded: true });
});

describe("/simulator route redirect", () => {
  it.each(["en", "vi"])("redirects /%s/simulator to /analytics?tab=simulator", async (locale) => {
    const { default: SimulatorRedirectPage } = await import("@/app/[locale]/simulator/page");
    await SimulatorRedirectPage({ params: Promise.resolve({ locale }) });
    expect(nav.redirect).toHaveBeenCalledWith({
      href: "/analytics?tab=simulator",
      locale,
    });
  });
});

describe("MobileBottomNav Simulator link and active state", () => {
  it("points Simulator in the More sheet to /analytics?tab=simulator and highlights Analytics on overview", async () => {
    nav.pathname = "/analytics";
    nav.searchParams = new URLSearchParams();

    const { MobileBottomNav } = await import("@/components/MobileBottomNav");
    render(<MobileBottomNav />);

    const analyticsLink = screen.getByText("MobileNav.analytics").closest("a")!;
    const moreButton = screen.getByText("MobileNav.more").closest("button")!;
    expect(analyticsLink.className).toContain("text-emerald-400");
    expect(moreButton.className).not.toContain("text-emerald-400");

    fireEvent.click(moreButton);
    const simLink = screen.getByText("MobileNav.sheet_simulator").closest("a")!;
    expect(simLink).toHaveAttribute("href", "/analytics?tab=simulator");
    expect(simLink.className).not.toContain("bg-emerald-500/15");
  });

  it("highlights Simulator (and More) instead of Analytics overview when on /analytics?tab=simulator", async () => {
    nav.pathname = "/analytics";
    nav.searchParams = new URLSearchParams("tab=simulator");

    const { MobileBottomNav } = await import("@/components/MobileBottomNav");
    render(<MobileBottomNav />);

    const analyticsLink = screen.getByText("MobileNav.analytics").closest("a")!;
    const moreButton = screen.getByText("MobileNav.more").closest("button")!;
    expect(analyticsLink.className).not.toContain("text-emerald-400");
    expect(moreButton.className).toContain("text-emerald-400");

    fireEvent.click(moreButton);
    const simLink = screen.getByText("MobileNav.sheet_simulator").closest("a")!;
    expect(simLink).toHaveAttribute("href", "/analytics?tab=simulator");
    expect(simLink.className).toContain("bg-emerald-500/15");
  });
});

describe("AccountsPage Simulator CTA", () => {
  it("exposes a quick link to /analytics?tab=simulator in the header and Account Rules form, with no stale /simulator links", async () => {
    const { default: AccountsPage } = await import("@/app/[locale]/accounts/page");
    render(<AccountsPage />);

    const headerCta = screen.getByText("Accounts.cta_run_simulator").closest("a");
    expect(headerCta).not.toBeNull();
    expect(headerCta).toHaveAttribute("href", "/analytics?tab=simulator");
    expect(document.querySelector('a[href="/simulator"]')).toBeNull();

    // Open New Account form and verify Account Rules area also exposes the CTA
    fireEvent.click(screen.getByText("Accounts.new_account"));
    const simLinks = screen.getAllByText("Accounts.cta_run_simulator").map((el) => el.closest("a"));
    expect(simLinks.length).toBeGreaterThanOrEqual(1);
    for (const link of simLinks) {
      expect(link).toHaveAttribute("href", "/analytics?tab=simulator");
    }
  });
});
