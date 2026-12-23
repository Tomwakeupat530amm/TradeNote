// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import type React from "react";
import { installDomStubs, createToastSpy } from "@/test-utils/componentMocks";
import { PRIVACY_MASK } from "@/lib/format";
import { HardStopError } from "@/lib/hardStop";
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

  it("shows the account cashflow row when purchaseCost is 0 but net payouts are > 0, and respects Privacy Mode", async () => {
    const { useAccountStore } = await import("@/store/useAccountStore");
    const { usePayoutStore } = await import("@/store/usePayoutStore");
    const { usePreferenceStore } = await import("@/store/usePreferenceStore");

    const fundedNoCost: Account = {
      id: "acc-vest-funded",
      name: "Vest 1-Step Funded",
      type: "Vest - Funded",
      initialBalance: 25_000,
      purchaseCost: 0,
      rules: {
        trailingMaxDrawdown: 1500,
        consistencyPercent: 0,
        payoutProgram: "vest_funded",
        profitSplit: 80,
      },
    };
    useAccountStore.setState({ accounts: [fundedNoCost], activeAccountId: fundedNoCost.id });
    usePayoutStore.setState({
      payouts: [{ id: "p-vest", accountId: fundedNoCost.id, amount: 2000, date: "2026-12-10T10:00:00Z" }],
      allPayoutsLoaded: true,
    });

    const { default: AccountsPage } = await import("@/app/[locale]/accounts/page");
    const { rerender } = render(<AccountsPage />);
    await settle();

    const row = screen.getByTestId("account-card-cashflow");
    expect(row).toHaveTextContent("Accounts.card_cashflow_label");
    expect(row).toHaveTextContent("$0");
    // $2,000 gross * 80% split = +$1,600 net share
    expect(row).toHaveTextContent("+$1,600");

    usePreferenceStore.setState({
      preferences: { timezone: "UTC", baseCurrency: "USD", privacyMode: true } as never,
      prefsLoaded: true,
    });
    rerender(<AccountsPage />);
    await settle();

    expect(row).toHaveTextContent(PRIVACY_MASK);
    expect(row).not.toHaveTextContent("$1,600");
  });

  it("pre-fills purchaseCost from template evalFee on new account and preserves non-empty cost when editing", async () => {
    const { default: AccountsPage } = await import("@/app/[locale]/accounts/page");
    render(<AccountsPage />);
    await settle();

    // New account: selecting Vest 1-Step $5K pre-fills evalFee = 90, balance = 5000, quickAssets = NAS100-PERP...
    fireEvent.click(screen.getByText("Accounts.new_account"));
    const templateSelect = screen.getByLabelText("Accounts.template_label") as HTMLSelectElement;
    fireEvent.change(templateSelect, { target: { value: "vest_1step_5k" } });

    expect((screen.getByLabelText("Accounts.account_name_label") as HTMLInputElement).value).toBe("Vest 1-Step $5K");
    expect((screen.getByLabelText("Accounts.initial_balance_label") as HTMLInputElement).value).toBe("5000");
    expect((screen.getByLabelText("Accounts.purchase_cost_label") as HTMLInputElement).value).toBe("90");
    expect((screen.getByLabelText("Accounts.quick_assets_label") as HTMLInputElement).value).toContain("NAS100-PERP");

    // Switching template while still creating updates purchaseCost to new template's evalFee (430)
    fireEvent.change(templateSelect, { target: { value: "vest_1step_25k" } });
    expect((screen.getByLabelText("Accounts.purchase_cost_label") as HTMLInputElement).value).toBe("430");

    // Cancel and edit existing account with existing purchaseCost = 200 -> applying template keeps 200
    fireEvent.click(screen.getByText("Common.cancel"));
    fireEvent.click(screen.getAllByText("Accounts.edit")[0]);
    expect((screen.getByLabelText("Accounts.purchase_cost_label") as HTMLInputElement).value).toBe("200");
    fireEvent.change(screen.getByLabelText("Accounts.template_label"), { target: { value: "vest_1step_5k" } });
    expect((screen.getByLabelText("Accounts.purchase_cost_label") as HTMLInputElement).value).toBe("200");

    // Edit account with blank/0 purchaseCost -> applying template fills evalFee = 90
    fireEvent.click(screen.getByText("Common.cancel"));
    fireEvent.click(screen.getAllByText("Accounts.edit")[2]);
    expect((screen.getByLabelText("Accounts.purchase_cost_label") as HTMLInputElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("Accounts.template_label"), { target: { value: "vest_1step_5k" } });
    expect((screen.getByLabelText("Accounts.purchase_cost_label") as HTMLInputElement).value).toBe("90");
  });
});

describe("Accounts Archive / Restore Lifecycle", () => {
  it("hides archived section when none archived, partitions archived accounts into collapsed section, and preserves Real Prop Cashflow", async () => {
    const { useAccountStore } = await import("@/store/useAccountStore");
    const { default: AccountsPage } = await import("@/app/[locale]/accounts/page");

    const { rerender } = render(<AccountsPage />);
    await settle();

    // Initially no archived accounts -> archived section not rendered
    expect(screen.queryByTestId("archived-accounts-section")).toBeNull();

    // Mark acc-blown as archived
    useAccountStore.setState({
      accounts: [
        ACCOUNTS[0],
        { ...ACCOUNTS[1], rules: { ...ACCOUNTS[1].rules, archived: true } },
        ACCOUNTS[2],
      ],
      activeAccountId: ACCOUNTS[0].id,
    });
    rerender(<AccountsPage />);
    await settle();

    // Active grid has 2 cards (acc-funded, acc-free); archived card not in active grid
    const activeGrid = screen.getByTestId("active-accounts-grid");
    expect(activeGrid).toHaveTextContent("Topstep Funded 50K");
    expect(activeGrid).toHaveTextContent("Personal Account");
    expect(activeGrid).not.toHaveTextContent("Apex Eval #1 (Blown)");

    // Collapsible archived section is rendered and collapsed by default
    const toggle = screen.getByTestId("archived-accounts-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("archived-accounts-grid")).toBeNull();

    // Real Prop Cashflow STILL includes the archived account's $300 cost and $300 payout!
    const strip = screen.getByTestId("prop-cashflow-strip");
    expect(strip).toHaveTextContent("$500.00");
    expect(strip).toHaveTextContent("$1,500.00");
    expect(strip).toHaveTextContent("+$1,000.00");

    // Expand archived section -> archived card and Restore button appear
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const archivedGrid = screen.getByTestId("archived-accounts-grid");
    expect(archivedGrid).toHaveTextContent("Apex Eval #1 (Blown)");
    expect(screen.getByTestId("restore-account-acc-blown")).toBeInTheDocument();
  });

  it("archives currently active account, auto-switches to next non-archived account, and restores back", async () => {
    const { useAccountStore } = await import("@/store/useAccountStore");
    const setActiveSpy = vi.fn((id: string) => useAccountStore.setState({ activeAccountId: id }));
    const updateSpy = vi.fn(async (id: string, updates: Partial<Account>) => {
      useAccountStore.setState((s) => ({
        accounts: s.accounts.map((a) => (a.id === id ? { ...a, ...updates } : a)),
      }));
    });
    useAccountStore.setState({
      accounts: ACCOUNTS,
      activeAccountId: "acc-funded",
      updateAccount: updateSpy,
      setActiveAccount: setActiveSpy,
    } as never);

    const { default: AccountsPage } = await import("@/app/[locale]/accounts/page");
    render(<AccountsPage />);
    await settle();

    // Archive active account (acc-funded)
    fireEvent.click(screen.getByTestId("archive-account-acc-funded"));
    await settle();

    expect(updateSpy).toHaveBeenCalledWith(
      "acc-funded",
      expect.objectContaining({
        rules: expect.objectContaining({ archived: true }),
      }),
    );
    expect(setActiveSpy).toHaveBeenCalledWith("acc-blown");
    expect(useAccountStore.getState().activeAccountId).toBe("acc-blown");

    // Expand archived section and restore acc-funded
    fireEvent.click(screen.getByTestId("archived-accounts-toggle"));
    fireEvent.click(screen.getByTestId("restore-account-acc-funded"));
    await settle();

    expect(updateSpy).toHaveBeenCalledWith(
      "acc-funded",
      expect.objectContaining({
        rules: expect.objectContaining({ archived: false }),
      }),
    );
    expect(screen.queryByTestId("archived-accounts-section")).toBeNull();
    expect(screen.getByTestId("active-accounts-grid")).toHaveTextContent("Topstep Funded 50K");
  });

  it("handles HardStopError cleanly with localized toast when archive or restore is rejected", async () => {
    const { useAccountStore } = await import("@/store/useAccountStore");
    const updateSpy = vi.fn(async () => {
      throw new HardStopError("HARD_STOP_CONFIG_LOCKED");
    });
    useAccountStore.setState({
      accounts: [
        ACCOUNTS[0],
        { ...ACCOUNTS[1], rules: { ...ACCOUNTS[1].rules, archived: true } },
      ],
      activeAccountId: ACCOUNTS[0].id,
      updateAccount: updateSpy,
    } as never);

    const { default: AccountsPage } = await import("@/app/[locale]/accounts/page");
    render(<AccountsPage />);
    await settle();

    fireEvent.click(screen.getByTestId("archive-account-acc-funded"));
    await settle();
    expect(h.toast?.error).toHaveBeenCalledWith("HardStop.configLocked");

    h.toast?.error.mockClear();
    fireEvent.click(screen.getByTestId("archived-accounts-toggle"));
    fireEvent.click(screen.getByTestId("restore-account-acc-blown"));
    await settle();
    expect(h.toast?.error).toHaveBeenCalledWith("HardStop.configLocked");
  });

  it("preserves rules.archived = true when editing an archived account", async () => {
    const { useAccountStore } = await import("@/store/useAccountStore");
    const updateSpy = vi.fn(async () => {});
    useAccountStore.setState({
      accounts: [
        ACCOUNTS[0],
        { ...ACCOUNTS[1], rules: { ...ACCOUNTS[1].rules, archived: true } },
      ],
      activeAccountId: ACCOUNTS[0].id,
      updateAccount: updateSpy,
    } as never);

    const { default: AccountsPage } = await import("@/app/[locale]/accounts/page");
    render(<AccountsPage />);
    await settle();

    fireEvent.click(screen.getByTestId("archived-accounts-toggle"));
    const archivedCard = screen.getByTestId("account-card-acc-blown");
    const editBtn = archivedCard.querySelector("button:nth-of-type(2)") as HTMLButtonElement;
    fireEvent.click(editBtn);
    fireEvent.click(screen.getByText("Accounts.save_account"));
    await settle();

    expect(updateSpy).toHaveBeenCalledWith(
      "acc-blown",
      expect.objectContaining({
        rules: expect.objectContaining({ archived: true }),
      }),
    );
  });
});
