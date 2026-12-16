// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import type React from "react";
import { installDomStubs, createToastSpy } from "@/test-utils/componentMocks";
import { PRIVACY_MASK } from "@/lib/format";
import type { Account } from "@/store/useAccountStore";
import type { AccountPayout } from "@/store/usePayoutStore";

const h = vi.hoisted(() => ({
  toast: null as null | ReturnType<typeof createToastSpy>,
}));

vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          order: async () => ({ data: [], error: null }),
        }),
        order: async () => ({ data: [], error: null }),
      }),
    }),
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      getSession: async () => ({ data: { session: null }, error: null }),
    },
  },
}));
vi.mock("@/hooks/useEstimatedRiskCounts", () => ({
  useEstimatedRiskCounts: () => ({}),
}));
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("sonner", async () => {
  const m = await import("@/test-utils/componentMocks");
  h.toast = m.createToastSpy();
  return m.sonnerMock(h.toast);
});
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("@/i18n/routing", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [key: string]: unknown }) => (
    <a href={typeof href === "string" ? href : "/"} {...rest}>{children}</a>
  ),
}));

const ACCOUNTS: Account[] = [
  {
    id: "acc-funded",
    name: "Topstep Funded 50K",
    type: "Topstep - Funded",
    initialBalance: 50000,
    purchaseCost: 200,
    rules: { trailingMaxDrawdown: 2000, consistencyPercent: 50 },
  },
  {
    id: "acc-blown",
    name: "Apex Eval #1 (Blown)",
    type: "Apex - Challenge",
    initialBalance: 50000,
    purchaseCost: 300,
    rules: { trailingMaxDrawdown: 2500, consistencyPercent: 30 },
  },
  {
    id: "acc-free",
    name: "Personal Account",
    type: "Binance - Personal",
    initialBalance: 10000,
    purchaseCost: 0,
    rules: { trailingMaxDrawdown: 1000, consistencyPercent: 0 },
  },
];

const PAYOUTS: AccountPayout[] = [
  { id: "p1", accountId: "acc-funded", amount: 1200, date: "2026-12-01T10:00:00Z" },
  { id: "p2", accountId: "acc-blown", amount: 300, date: "2026-11-15T10:00:00Z" },
];

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

beforeAll(() => {
  installDomStubs();
});

beforeEach(async () => {
  vi.clearAllMocks();
  const { useAuthStore } = await import("@/store/useAuthStore");
  const { usePreferenceStore } = await import("@/store/usePreferenceStore");
  const { useAccountStore } = await import("@/store/useAccountStore");
  const { usePayoutStore } = await import("@/store/usePayoutStore");

  useAuthStore.setState({ user: { id: "user-1" } as never });
  usePreferenceStore.setState({
    preferences: { timezone: "UTC", baseCurrency: "USD", privacyMode: false } as never,
    prefsLoaded: true,
  });
  useAccountStore.setState({
    accounts: ACCOUNTS,
    activeAccountId: "acc-funded",
  });
  usePayoutStore.setState({
    payouts: PAYOUTS,
    allPayoutsLoaded: true,
    isLoading: false,
    schemaUnavailable: false,
    lastError: null,
  });
});

describe("Accounts Real Prop Cashflow UI", () => {
  it("renders portfolio-wide Real Prop Cashflow strip aggregating ALL accounts and payouts", async () => {
    const { default: AccountsPage } = await import("@/app/[locale]/accounts/page");
    render(<AccountsPage />);
    await settle();

    const strip = screen.getByTestId("prop-cashflow-strip");
    expect(strip).toHaveTextContent("Accounts.cashflow_title");
    // Total spent = 200 + 300 + 0 = $500.00
    expect(strip).toHaveTextContent("$500.00");
    // Total payouts = 1200 + 300 = $1,500.00
    expect(strip).toHaveTextContent("$1,500.00");
    // Net cashflow = +$1,000.00
    expect(strip).toHaveTextContent("+$1,000.00");
    // ROI badge shown when totalSpent > 0
    expect(strip).toHaveTextContent("Accounts.cashflow_roi_badge");
    // Empty hint hidden when totalSpent > 0
    expect(strip).not.toHaveTextContent("Accounts.cashflow_empty_hint");

    // Per-account cost/payout badge shown only on accounts with purchaseCost > 0
    expect(screen.getAllByTestId("account-card-cashflow")).toHaveLength(2);
  });

  it("triggers fetchAllPayouts on mount when allPayoutsLoaded is false", async () => {
    const { usePayoutStore } = await import("@/store/usePayoutStore");
    const fetchAllSpy = vi.fn(async () => {});
    usePayoutStore.setState({
      allPayoutsLoaded: false,
      fetchAllPayouts: fetchAllSpy,
    } as never);

    const { default: AccountsPage } = await import("@/app/[locale]/accounts/page");
    render(<AccountsPage />);
    await settle();

    expect(fetchAllSpy).toHaveBeenCalledTimes(1);
  });

  it("shows helper caption and omits ROI badge when totalSpent === 0", async () => {
    const { useAccountStore } = await import("@/store/useAccountStore");
    const { usePayoutStore } = await import("@/store/usePayoutStore");
    useAccountStore.setState({
      accounts: [{ ...ACCOUNTS[2], purchaseCost: 0 }],
      activeAccountId: ACCOUNTS[2].id,
    });
    usePayoutStore.setState({ payouts: [], allPayoutsLoaded: true });

    const { default: AccountsPage } = await import("@/app/[locale]/accounts/page");
    render(<AccountsPage />);
    await settle();

    const strip = screen.getByTestId("prop-cashflow-strip");
    expect(strip).toHaveTextContent("Accounts.cashflow_empty_hint");
    expect(strip).not.toHaveTextContent("Accounts.cashflow_roi_badge");
    expect(screen.queryByTestId("account-card-cashflow")).toBeNull();
  });

  it("creates and edits accounts with optional purchaseCost persisted via useAccountStore", async () => {
    const { useAccountStore } = await import("@/store/useAccountStore");
    const addSpy = vi.fn(async () => {});
    const updateSpy = vi.fn(async () => {});
    useAccountStore.setState({
      addAccount: addSpy,
      updateAccount: updateSpy,
    } as never);

    const { default: AccountsPage } = await import("@/app/[locale]/accounts/page");
    render(<AccountsPage />);
    await settle();

    // Open New Account form
    fireEvent.click(screen.getByText("Accounts.new_account"));
    fireEvent.change(screen.getByLabelText("Accounts.account_name_label"), { target: { value: "Vest Eval" } });
    fireEvent.change(screen.getByLabelText("Accounts.platform_label"), { target: { value: "Vest" } });
    const costInput = screen.getByLabelText("Accounts.purchase_cost_label") as HTMLInputElement;
    expect(costInput.min).toBe("0");
    fireEvent.change(costInput, { target: { value: "149.5" } });

    fireEvent.click(screen.getByText("Accounts.save_account"));
    await settle();

    expect(addSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Vest Eval",
        purchaseCost: 149.5,
      }),
    );

    // Edit existing account and update purchaseCost
    fireEvent.click(screen.getAllByText("Accounts.edit")[0]);
    const editCostInput = screen.getByLabelText("Accounts.purchase_cost_label") as HTMLInputElement;
    expect(editCostInput.value).toBe("200");
    fireEvent.change(editCostInput, { target: { value: "350" } });
    fireEvent.click(screen.getByText("Accounts.save_account"));
    await settle();

    expect(updateSpy).toHaveBeenCalledWith(
      "acc-funded",
      expect.objectContaining({
        purchaseCost: 350,
      }),
    );
  });

  it("masks cashflow amounts in Privacy Mode", async () => {
    const { usePreferenceStore } = await import("@/store/usePreferenceStore");
    usePreferenceStore.setState({
      preferences: { timezone: "UTC", baseCurrency: "USD", privacyMode: true } as never,
      prefsLoaded: true,
    });

    const { default: AccountsPage } = await import("@/app/[locale]/accounts/page");
    render(<AccountsPage />);
    await settle();

    const strip = screen.getByTestId("prop-cashflow-strip");
    expect(strip).toHaveTextContent(PRIVACY_MASK);
    expect(strip).not.toHaveTextContent("$500");
    expect(strip).not.toHaveTextContent("$1,500");
    expect(strip).not.toHaveTextContent("$1,000");

    const cardLines = screen.getAllByTestId("account-card-cashflow");
    expect(cardLines[0]).toHaveTextContent(PRIVACY_MASK);
    expect(cardLines[0]).not.toHaveTextContent("$200");
  });
});
