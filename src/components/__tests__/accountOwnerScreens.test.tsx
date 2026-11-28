// @vitest-environment jsdom
/** Settings account block, orphan cleanup card, account delete confirmation and the playbook image paste zone. */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { installDomStubs } from "@/test-utils/componentMocks";
import { memoryStorage, createSupabaseMock } from "@/store/__tests__/storeTestHarness";
import type { Account } from "@/store/useAccountStore";

vi.setConfig({ testTimeout: 30_000 });

const mock = vi.hoisted(() => ({
  current: null as null | ReturnType<typeof import("@/store/__tests__/storeTestHarness").createSupabaseMock>,
  retry: null as null | ReturnType<typeof import("vitest").vi.fn>,
}));
vi.mock("@/lib/supabase", () => ({
  get supabase() {
    return mock.current!.client;
  },
}));
vi.mock("@/lib/orphanScreenshots", () => {
  const retryOrphanQueue = vi.fn(async () => ({ removed: [], dropped: [], failed: [] }));
  mock.retry = retryOrphanQueue;
  return { retryOrphanQueue, scanOrphans: vi.fn(), deleteOrphans: vi.fn(), defaultQueueStore: () => null };
});
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("sonner", async () => (await import("@/test-utils/componentMocks")).sonnerMock());
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("@/i18n/routing", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  Link: ({ children }: { children: React.ReactNode }) => children,
}));

const ACC = {
  id: "acc-1",
  name: "Prop",
  type: "Prop Firm Challenge",
  initialBalance: 50_000,
  rules: { trailingMaxDrawdown: 2000, maxDailyLoss: 100, maxDailyLossType: "$", enableHardStop: false },
} as unknown as Account;

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

beforeAll(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  mock.current = createSupabaseMock();
  installDomStubs();
});

beforeEach(async () => {
  localStorage.clear();
  mock.retry?.mockClear();
  const { useAuthStore } = await import("@/store/useAuthStore");
  const { usePreferenceStore } = await import("@/store/usePreferenceStore");
  const { useAccountStore } = await import("@/store/useAccountStore");
  const { useTradeStore } = await import("@/store/useTradeStore");
  const { usePlaybookStore } = await import("@/store/usePlaybookStore");
  useAuthStore.setState({ user: { id: "user-1", email: "a@b.c" } as never });
  usePreferenceStore.setState({ preferences: { timezone: "UTC" } as never, prefsLoaded: true });
  useAccountStore.setState({ accounts: [ACC], activeAccountId: "acc-1" });
  useTradeStore.setState({ trades: [] });
  usePlaybookStore.setState({ playbooks: [], fetchPlaybooks: vi.fn(async () => {}) } as never);
});

describe("account owner screens", () => {
  it("Settings profile tab: has the account block (avatar/email/password)", async () => {
    const { default: SettingsPage } = await import("@/app/[locale]/settings/page");
    const { container } = render(<SettingsPage />);
    await settle();
    expect(container.querySelector('input[type="file"]') !== null).toBe(true);
    expect(container.querySelector('input[type="email"]') !== null).toBe(true);
    expect(container.querySelector('input[type="password"]') !== null).toBe(true);
    expect(screen.getByText("Settings.timezone")).toBeInTheDocument();
    expect(screen.getByText("Settings.base_currency")).toBeInTheDocument();
  });

  it("Settings app tab: renders OrphanCleanupCard", async () => {
    const { default: SettingsPage } = await import("@/app/[locale]/settings/page");
    render(<SettingsPage />);
    await settle();
    fireEvent.click(screen.getByText("Settings.app"));
    await settle();
    expect(screen.queryByTestId("orphan-cleanup-card") !== null).toBe(true);
  });

  it("OrphanCleanupCard renders and retries the queue", async () => {
    const { default: OrphanCleanupCard } = await import("@/components/OrphanCleanupCard");
    const { container } = render(<OrphanCleanupCard />);
    await settle();
    expect(container.innerHTML).not.toBe("");
    expect(mock.retry!.mock.calls.length > 0).toBe(true);
  });

  async function renderAccounts() {
    const { useAccountStore } = await import("@/store/useAccountStore");
    const del = vi.fn(async () => {});
    useAccountStore.setState({ deleteAccount: del } as never);
    const { default: AccountsPage } = await import("@/app/[locale]/accounts/page");
    render(<AccountsPage />);
    await settle();
    fireEvent.click(screen.getAllByText("Common.delete")[0]);
    return del;
  }

  it("Accounts delete only asks first; Cancel closes and deletes nothing", async () => {
    const del = await renderAccounts();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Accounts.delete_confirm_body");
    expect(del).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Common.cancel"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(del).not.toHaveBeenCalled();
  });

  it("Accounts delete: Escape deletes nothing", async () => {
    const del = await renderAccounts();
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(del).not.toHaveBeenCalled();
  });

  it("Accounts delete: confirming deletes that account once, even on a double click", async () => {
    const del = await renderAccounts();
    const confirm = screen.getByText("Accounts.delete_confirm_action").closest("button")!;
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await settle();
    expect(del).toHaveBeenCalledTimes(1);
    expect(del).toHaveBeenCalledWith("acc-1");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("Accounts delete: while deleting, Escape and Cancel do not close and focus stays inside", async () => {
    const del = await renderAccounts();
    del.mockImplementationOnce(() => new Promise<void>(() => {}));
    fireEvent.click(screen.getByText("Accounts.delete_confirm_action"));
    const dialog = screen.getByRole("alertdialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    fireEvent.click(screen.getByText("Common.cancel"));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("Accounts delete: a failed delete shows an error", async () => {
    const del = await renderAccounts();
    del.mockRejectedValueOnce(new Error("boom"));
    fireEvent.click(screen.getByText("Accounts.delete_confirm_action"));
    await settle();
    const { toast } = await import("sonner");
    expect(toast.error).toHaveBeenCalledWith("Common.failed_delete");
  });

  it("Playbook modal: has the image paste zone", async () => {
    const { default: PlaybookPage } = await import("@/app/[locale]/playbook/page");
    render(<PlaybookPage />);
    await settle();
    fireEvent.click(screen.getAllByText(/Playbook\.(new_playbook|create|add)/)[0]);
    await settle();
    expect(screen.queryByText("Playbook.click_paste") !== null).toBe(true);
  });
});
