// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import "@/test-utils/componentMocks";
import { createToastSpy } from "@/test-utils/componentMocks";
import { UNRATED } from "@/lib/psychology";

const toastSpy = createToastSpy();

vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      getSession: async () => ({ data: { session: { access_token: "test-jwt" } }, error: null }),
    },
  },
}));
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("sonner", async () => (await import("@/test-utils/componentMocks")).sonnerMock(toastSpy));
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());

const ACC_ID = "acc-bv-5k";

async function seedStores() {
  const { useAccountStore } = await import("@/store/useAccountStore");
  const { useTradeStore } = await import("@/store/useTradeStore");
  const { usePayoutStore } = await import("@/store/usePayoutStore");
  const { usePreferenceStore } = await import("@/store/usePreferenceStore");

  useAccountStore.setState({
    accounts: [
      {
        id: ACC_ID,
        name: "Better Vest $5K Eval",
        type: "Better Vest - Eval",
        initialBalance: 5000,
        rules: {
          drawdownMode: "Static",
          trailingMaxDrawdown: 250,
          profitTarget: 500,
          defaultRiskType: "$",
          defaultRiskValue: 10,
          maxTradesPerDay: 5,
        },
      },
    ],
    activeAccountId: ACC_ID,
  });

  useTradeStore.setState({
    trades: [
      {
        id: "t-1",
        accountId: ACC_ID,
        asset: "NDX-USD-PERP",
        lotSize: 0.5,
        pnl: -6.62,
        result: "Loss",
        setup: UNRATED,
        confluences: [],
        emotion: "Calm",
        mistake: "Revenge Trading",
        notes: "Stop Loss",
        date: "2026-12-16T15:00:00.000Z",
        riskAmount: 10,
        rMultiple: -0.66,
        riskIsEstimated: false,
        session: "New York",
        side: "Long",
        fee: 0.65,
        funding: 0,
      },
      {
        id: "t-2",
        accountId: ACC_ID,
        asset: "ETH-USD-PERP",
        lotSize: 1,
        pnl: 19.35,
        result: "Win",
        setup: UNRATED,
        confluences: [],
        emotion: "Calm",
        mistake: "None",
        notes: "Take Profit — Clean rejection",
        date: "2026-12-16T15:02:00.000Z",
        riskAmount: 10,
        rMultiple: 1.94,
        riskIsEstimated: false,
        session: "New York",
        side: "Short",
        fee: 0.65,
        funding: 0,
      },
    ],
    isLoading: false,
    isLoadingMore: false,
    loadError: null,
    isFullyLoaded: true,
    loadedAccountId: ACC_ID,
  });

  usePayoutStore.setState({ payouts: [] });
  usePreferenceStore.setState({ preferences: { timezone: "UTC" } as never, prefsLoaded: true });
}

describe("AICoachModal Copy Prompt for Gemini Pro & enriched API payload", () => {
  const writeText = vi.fn();

  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    writeText.mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    await seedStores();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("copies full Gemini Pro prompt from the initial empty state and shows copied toast", async () => {
    const { AICoachModal } = await import("@/components/AICoachModal");
    render(<AICoachModal isOpen onClose={() => {}} />);

    const emptyCopyBtn = screen.getByTestId("ai-coach-copy-prompt-empty");
    expect(emptyCopyBtn).not.toBeDisabled();
    fireEvent.click(emptyCopyBtn);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    const copiedPrompt = String(writeText.mock.calls[0][0]);
    expect(copiedPrompt).toContain("Better Vest $5K Eval");
    expect(copiedPrompt).toContain("$5,000.00");
    expect(copiedPrompt).toContain("NDX-USD-PERP");
    expect(copiedPrompt).toContain("ETH-USD-PERP");
    expect(copiedPrompt).toContain("Take Profit — Clean rejection");
    expect(toastSpy.success).toHaveBeenCalledWith("AICoach.toast_prompt_copied");
  });

  it("sends enriched accountContext payload to /api/ai-coach and keeps Copy Prompt available in results view", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        success: true,
        model: "gemini-3.5-flash-lite",
        analysis: {
          big_leak: "Revenge leak -$6.62",
          real_edge: "ETH Short +$19.35",
          what_if: "+$25.97 without mistake",
          action_rule: "Wait 10m after any loss.",
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { AICoachModal } = await import("@/components/AICoachModal");
    render(<AICoachModal isOpen onClose={() => {}} />);

    fireEvent.click(screen.getByTestId("ai-coach-run"));

    await waitFor(() => {
      expect(screen.getByText("Revenge leak -$6.62")).toBeInTheDocument();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sent = JSON.parse(String(init.body));
    expect(sent.accountContext).toEqual({
      initialBalance: 5000,
      currentBalance: 5012.73,
      maxDrawdown: 250,
      remainingBuffer: 262.73,
      profitTarget: 500,
      accountRisk1R: 10,
      maxTradesPerDay: 5,
    });
    expect(sent.totalPnL).toBe(12.73);
    expect(sent.feeInR).toBe(0.13);
    expect(sent.quickRevengeCount).toBe(1);
    expect(sent.exitReasonBreakdown).toEqual({
      "Stop Loss": { count: 1, pnl: -6.62, winRate: 0 },
      "Take Profit": { count: 1, pnl: 19.35, winRate: 100 },
    });

    // Copy Prompt button in header remains active in results view
    const headerCopyBtn = screen.getByTestId("ai-coach-copy-prompt");
    expect(headerCopyBtn).not.toBeDisabled();
    fireEvent.click(headerCopyBtn);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
  });

  it("handles 403 FORBIDDEN cleanly with toast + inline allowlist notice and Copy Prompt shortcut", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({ error: "FORBIDDEN" }, { status: 403 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { AICoachModal } = await import("@/components/AICoachModal");
    render(<AICoachModal isOpen onClose={() => {}} />);

    fireEvent.click(screen.getByTestId("ai-coach-run"));

    await waitFor(() => {
      expect(toastSpy.error).toHaveBeenCalledWith("AICoach.errors.FORBIDDEN");
    });

    const notice = screen.getByTestId("ai-coach-forbidden-notice");
    expect(notice).toBeInTheDocument();
    expect(notice).toHaveTextContent("AICoach.errors.FORBIDDEN");
    expect(notice).toHaveTextContent("AICoach.copy_prompt_gemini");
  });

  it("EN and VI message catalogs include matching Copy Prompt and 403 FORBIDDEN allowlist translations", () => {
    const en = JSON.parse(readFileSync(path.join(process.cwd(), "messages/en.json"), "utf8"));
    const viMsg = JSON.parse(readFileSync(path.join(process.cwd(), "messages/vi.json"), "utf8"));
    for (const key of ["copy_prompt_gemini", "prompt_copied", "toast_prompt_copied", "toast_copy_failed"]) {
      expect(en.AICoach[key]).toBeTruthy();
      expect(viMsg.AICoach[key]).toBeTruthy();
    }
    expect(en.AICoach.copy_prompt_gemini).toBe("Copy Prompt for Gemini Pro");
    expect(viMsg.AICoach.copy_prompt_gemini).toBe("Copy Prompt cho Gemini Pro");
    expect(en.AICoach.errors.FORBIDDEN).toMatch(/allowlist/i);
    expect(en.AICoach.errors.FORBIDDEN).toContain("Copy Prompt for Gemini Pro");
    expect(viMsg.AICoach.errors.FORBIDDEN).toMatch(/email/i);
    expect(viMsg.AICoach.errors.FORBIDDEN).toContain("Copy Prompt cho Gemini Pro");
  });
});
