// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";

vi.setConfig({ testTimeout: 30_000 });
vi.mock("next-intl", async () => ({ ...(await import("@/test-utils/componentMocks")).nextIntlMock(), useLocale: () => "en" }));
vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: { access_token: "jwt" } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  },
}));

import TelegramCard, { useTelegramStatus } from "@/components/TelegramCard";

function Card() {
  return <TelegramCard telegram={useTelegramStatus()} />;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TelegramCard", () => {
  it("shows nothing when the server says not configured", async () => {
    const fetchMock = vi.fn(async () => Response.json({ error: "NOT_CONFIGURED" }, { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<Card />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(container.innerHTML).toBe("");
  });

  it("offers connect when configured and unlinked", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ linked: false, accountId: null }));
    render(<Card />);
    expect(await screen.findByRole("button")).toBeTruthy();
  });

  it("says to press Connect first when unlinked", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ linked: false, accountId: null }));
    render(<Card />);
    expect(await screen.findByText("Telegram.connect_note")).toBeTruthy();
  });

  it.each(["service_key", "table", "bot_token"])("shows the %s problem and no Connect button", async (problem) => {
    vi.stubGlobal("fetch", async () => Response.json({ linked: false, accountId: null, problem }));
    render(<Card />);
    expect(await screen.findByText(`Telegram.problem_${problem}`)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
