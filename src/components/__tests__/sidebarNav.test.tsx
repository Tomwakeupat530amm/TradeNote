// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import type React from "react";
import "@/test-utils/componentMocks";

const navState = vi.hoisted(() => ({ pathname: "/" }));

vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("@/i18n/routing", () => ({
  usePathname: () => navState.pathname,
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode; [key: string]: unknown }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      getSession: async () => ({ data: { session: null }, error: null }),
    },
  },
}));

beforeEach(async () => {
  navState.pathname = "/";
  const { useAuthStore } = await import("@/store/useAuthStore");
  const { useSidebarStore } = await import("@/store/useSidebarStore");
  useAuthStore.setState({ user: { id: "u1", email: "a@b.c" } as never, signOut: vi.fn() } as never);
  useSidebarStore.setState({ isCollapsed: false });
});

describe("Sidebar core navigation", () => {
  it("renders only the 4 core nav items (dashboard, journal, analytics, accounts) and excludes simulator", async () => {
    const { Sidebar } = await import("@/components/Sidebar");
    render(<Sidebar />);

    const nav = screen.getByRole("navigation");
    const primaryList = nav.querySelector("ul > li > ul");
    expect(primaryList).not.toBeNull();

    const links = Array.from(primaryList!.querySelectorAll("a"));
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/",
      "/journal",
      "/analytics",
      "/accounts",
    ]);

    expect(screen.getByText("Navigation.dashboard")).toBeInTheDocument();
    expect(screen.getByText("Navigation.journal")).toBeInTheDocument();
    expect(screen.getByText("Navigation.analytics")).toBeInTheDocument();
    expect(screen.getByText("Navigation.accounts")).toBeInTheDocument();
    expect(screen.queryByText("Navigation.simulator")).toBeNull();
    expect(nav.querySelector('a[href="/simulator"]')).toBeNull();

    // Settings footer link remains intact
    expect(nav.querySelector('a[href="/settings"]')).not.toBeNull();
  });
});
