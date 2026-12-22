// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@/test-utils/componentMocks";

vi.setConfig({ testTimeout: 30_000 });

const nav = vi.hoisted(() => ({ tab: null as string | null }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(nav.tab ? { tab: nav.tab } : {}) }));
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("@/i18n/routing", () => ({
  Link: ({ href, ...props }: { href: string }) => <a href={href} {...props} />,
}));
vi.mock("@/components/OrphanCleanupCard", () => ({ default: () => <div data-testid="orphan-cleanup-stub" /> }));
vi.mock("@/components/TimezoneSuggestionBanner", () => ({ default: () => null }));
vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: { access_token: "jwt" } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  },
}));

import SettingsPage from "@/app/[locale]/settings/page";
import { usePreferenceStore } from "@/store/usePreferenceStore";

const TAB = { name: "Telegram.title" };
const HINT = "Settings.telegram_hint";

function server(body: object, status = 200) {
  const fetchMock = vi.fn(async () => Response.json(body, { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  nav.tab = null;
  localStorage.clear();
  usePreferenceStore.setState({ fetchPreferences: vi.fn().mockResolvedValue(undefined), isLoading: false });
});
afterEach(() => vi.unstubAllGlobals());

describe("Settings Telegram tab", () => {
  it("lists the tab when configured and shows the card alone, with one status request", async () => {
    const fetchMock = server({ linked: false, accountId: null });
    render(<SettingsPage />);
    fireEvent.click(await screen.findByRole("button", TAB));
    expect(screen.getByTestId("telegram-card")).toBeInTheDocument();
    expect(screen.queryByTestId("full-backup-card")).toBeNull();
    expect(screen.queryByTestId("orphan-cleanup-stub")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("hides the tab and the hint when the status request fails, even with ?tab=telegram", async () => {
    nav.tab = "telegram";
    const fetchMock = server({ error: "NOT_CONFIGURED" }, 503);
    render(<SettingsPage />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole("button", TAB)).toBeNull();
    expect(screen.queryByText(HINT)).toBeNull();
    expect(screen.getByText("Settings.profile_info")).toBeInTheDocument();
  });

  it("opens the tab from ?tab=telegram", async () => {
    nav.tab = "telegram";
    server({ linked: false, accountId: null });
    render(<SettingsPage />);
    expect(await screen.findByTestId("telegram-card")).toBeInTheDocument();
  });

  it("opens another tab by id, and the default for an unknown value", async () => {
    server({ linked: true, accountId: null });
    nav.tab = "app";
    const first = render(<SettingsPage />);
    expect(screen.getByText("Settings.app_title")).toBeInTheDocument();
    first.unmount();
    nav.tab = "nope";
    render(<SettingsPage />);
    expect(screen.getByText("Settings.profile_info")).toBeInTheDocument();
  });

  it("shows the hint when configured and unlinked, opens the tab, and stays dismissed", async () => {
    server({ linked: false, accountId: null });
    const first = render(<SettingsPage />);
    const link = await screen.findByRole("link", { name: HINT });
    expect(link.getAttribute("href")).toBe("/settings?tab=telegram");
    fireEvent.click(screen.getByRole("button", { name: "Settings.telegram_hint_dismiss" }));
    expect(screen.queryByText(HINT)).toBeNull();
    first.unmount();
    render(<SettingsPage />);
    await screen.findByRole("button", TAB);
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it.each([{ linked: true }, { linked: false, problem: "table" }])("shows no hint for %o", async (status) => {
    server({ accountId: null, ...status });
    render(<SettingsPage />);
    await screen.findByRole("button", TAB);
    expect(screen.queryByText(HINT)).toBeNull();
  });
});
