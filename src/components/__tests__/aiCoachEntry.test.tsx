// @vitest-environment jsdom
/** AI Coach stays reachable: command palette action, analytics openers. */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import type React from "react";
import "@/test-utils/componentMocks";

vi.mock("@/lib/supabase", () => ({
  supabase: { auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } },
}));
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("sonner", async () => (await import("@/test-utils/componentMocks")).sonnerMock());
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("@/i18n/routing", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  Link: ({ children }: { children: React.ReactNode }) => children,
}));

describe("AI Coach entry points", () => {
  it("command palette lists the AI action", { timeout: 30_000 }, async () => {
    const { installDomStubs } = await import("@/test-utils/componentMocks");
    installDomStubs();
    Element.prototype.scrollIntoView = () => {};
    const { CommandPaletteModal } = await import("@/components/CommandPaletteModal");
    render(<CommandPaletteModal isOpen onClose={() => {}} />);
    expect(screen.queryAllByText("CommandPalette.action_ai_title").length).toBeGreaterThan(0);
  });

  it("analytics has two enabled openers", () => {
    const openers = readFileSync("src/app/[locale]/analytics/page.tsx", "utf8").split("onClick={() => setIsAICoachOpen(true)}");
    expect(openers.length).toBe(3);
    for (const chunk of openers.slice(1)) expect(chunk.slice(0, chunk.indexOf(">"))).not.toContain("disabled");
  });
});
