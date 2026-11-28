// @vitest-environment jsdom
/** Who gets in: route guard, login / signup / reset, sign-out, and leftover browser data. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type React from "react";
import "@/test-utils/componentMocks";

const h = vi.hoisted(() => ({
  path: "/",
  push: vi.fn(),
  createClient: vi.fn(),
  auth: {
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    getSession: vi.fn(),
    signInWithPassword: vi.fn(async () => ({ error: null })),
    signUp: vi.fn(async () => ({ data: { session: null }, error: null })),
    resetPasswordForEmail: vi.fn(async () => ({ error: null })),
    updateUser: vi.fn(async () => ({ error: null })),
    signOut: vi.fn(async () => ({ error: null })),
  },
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: h.createClient }));
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("sonner", async () => (await import("@/test-utils/componentMocks")).sonnerMock());
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("@/i18n/routing", () => ({
  useRouter: () => ({ push: h.push, replace: vi.fn() }),
  usePathname: () => h.path,
  Link: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/QuickLogTradeModal", () => ({ QuickLogTradeModal: () => null }));
vi.mock("@/components/LanguageSwitcher", () => ({ LanguageSwitcher: () => null }));

const USER = { id: "u1", email: "a@b.c" };
const session = (user: typeof USER | null) =>
  h.auth.getSession.mockResolvedValue({ data: { session: user ? { user } : null }, error: null });

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  localStorage.clear();
  h.path = "/";
  h.createClient.mockReturnValue({
    auth: h.auth,
    from: () => ({ select: () => ({ order: async () => ({ data: [], error: null }) }) }),
  });
  session(null);
});

async function renderGuard() {
  const { AuthProvider } = await import("@/components/AuthProvider");
  render(<AuthProvider><p>secret</p></AuthProvider>);
}

describe("route guard", () => {
  it.each(["/", "/journal", "/settings", "/accounts"])("signed out on %s: redirect to /auth, no content", async (p) => {
    h.path = p;
    await renderGuard();
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/auth"));
    expect(screen.queryByText("secret")).toBeNull();
  });

  it.each(["/auth", "/auth/reset"])("signed out on %s: page renders, no redirect", async (p) => {
    h.path = p;
    await renderGuard();
    await screen.findByText("secret");
    expect(h.push).not.toHaveBeenCalled();
  });

  it("signed in: content on a protected page; /auth sends home", async () => {
    session(USER);
    h.path = "/auth";
    await renderGuard();
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/"));
    expect(screen.getByText("secret")).toBeInTheDocument();
  });

  it("leftover demo data in the browser: real client, still redirected to /auth", async () => {
    localStorage.setItem("tradenote_guest_v1", "1");
    localStorage.setItem("tradenote_guest_db_v1", "{broken");
    localStorage.setItem("tradeNoteActiveAccount", "3c9d1f2e-8b4a-4e6c-a1d7-5f0b2e9c4a83");
    await renderGuard();
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/auth"));
    expect(h.createClient).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("secret")).toBeNull();
  });
});

describe("auth pages", () => {
  const type = (sel: string, value: string) =>
    document.querySelectorAll<HTMLInputElement>(sel).forEach((el) => fireEvent.change(el, { target: { value } }));

  async function renderAuth() {
    const { default: AuthPage } = await import("@/app/[locale]/auth/page");
    render(<AuthPage />);
    type('input[type="email"]', "a@b.c");
    type('input[type="password"]', "secret123");
  }

  it("login signs in and goes home", async () => {
    await renderAuth();
    fireEvent.submit(document.querySelector("form")!);
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/"));
    expect(h.auth.signInWithPassword).toHaveBeenCalledWith({ email: "a@b.c", password: "secret123" });
  });

  it("signup calls signUp and shows the check-email screen", async () => {
    await renderAuth();
    fireEvent.click(screen.getByText("Auth.switchToSignup"));
    fireEvent.submit(document.querySelector("form")!);
    await screen.findByText("Auth.checkEmailTitle");
    expect(h.auth.signUp).toHaveBeenCalledTimes(1);
  });

  it("forgot password sends a link to /{locale}/auth/reset", async () => {
    await renderAuth();
    fireEvent.click(screen.getByText("Auth.forgotPassword"));
    await waitFor(() => expect(h.auth.resetPasswordForEmail).toHaveBeenCalled());
    expect(h.auth.resetPasswordForEmail.mock.calls[0]).toEqual([
      "a@b.c",
      { redirectTo: expect.stringMatching(/\/(en|vi)\/auth\/reset$/) },
    ]);
  });

  it("reset page updates the password, signs out, returns to /auth", async () => {
    session(USER);
    const { default: ResetPage } = await import("@/app/[locale]/auth/reset/page");
    render(<ResetPage />);
    await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
    type('input[type="password"]', "newsecret123");
    fireEvent.submit(document.querySelector("form")!);
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/auth"));
    expect(h.auth.updateUser).toHaveBeenCalledWith({ password: "newsecret123" });
    expect(h.auth.signOut).toHaveBeenCalled();
  });

  it("offers no entry without an account", async () => {
    await renderAuth();
    expect(screen.queryByText(/demo|guest/i)).toBeNull();
  });
});

describe("sign-out", () => {
  const signOut = vi.fn();
  async function signedIn() {
    const { useAuthStore } = await import("@/store/useAuthStore");
    useAuthStore.setState({ user: USER as never, signOut } as never);
  }

  it("Sidebar calls signOut", async () => {
    await signedIn();
    const { Sidebar } = await import("@/components/Sidebar");
    render(<Sidebar />);
    fireEvent.click(screen.getAllByText("Sidebar.sign_out")[0]);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it("MobileBottomNav calls signOut", async () => {
    await signedIn();
    const { MobileBottomNav } = await import("@/components/MobileBottomNav");
    render(<MobileBottomNav />);
    fireEvent.click(screen.getByText("MobileNav.more"));
    fireEvent.click(screen.getByText("MobileNav.sheet_logout"));
    expect(signOut).toHaveBeenCalledTimes(1);
  });
});
