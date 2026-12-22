// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { UnratedMistakeTag } from "@/components/UnratedMistakeTag";
import { MistakeChips } from "@/components/MistakeChips";
import { buildNewTrade } from "@/lib/tradeForm";
import { UNRATED } from "@/lib/psychology";
import { useTradeStore, type Trade } from "@/store/useTradeStore";
import { usePreferenceStore } from "@/store/usePreferenceStore";

vi.mock("@/lib/supabase", () => ({
  supabase: { auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) } },
}));
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("sonner", async () => (await import("@/test-utils/componentMocks")).sonnerMock());

const updateTrade = vi.fn(async () => {});

beforeEach(() => {
  cleanup();
  updateTrade.mockClear();
  useTradeStore.setState({ updateTrade });
  usePreferenceStore.setState({ preferences: { mistakeTags: ["None", "Moved SL"] } as never });
});

describe("1-tap mistake tagging", () => {
  it("Quick Log with no chip still saves Unrated", () => {
    const built = buildNewTrade(
      { asset: "MNQ", lotSize: "1", pnl: "10", pnlSign: "+", riskAmount: "", notes: "", mistake: UNRATED },
      "acc",
    );
    expect(built.ok && built.value.mistake).toBe(UNRATED);
  });

  it("a second tap clears the chip", () => {
    const onSelect = vi.fn();
    render(<MistakeChips value="Moved SL" onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { pressed: true }));
    expect(onSelect).toHaveBeenCalledWith(UNRATED);
  });

  it("tags an unrated trade in two taps; rated trades get no control", () => {
    const trade = { id: "t1", mistake: UNRATED } as Trade;
    render(<UnratedMistakeTag trade={trade} />);
    fireEvent.click(screen.getByTestId("tag-mistake-t1"));
    fireEvent.click(screen.getByText("MistakeTagging.followed_rules"));
    expect(updateTrade).toHaveBeenCalledWith("t1", { mistake: "None" });
    cleanup();
    render(<UnratedMistakeTag trade={{ ...trade, mistake: "None" }} />);
    expect(screen.queryByTestId("tag-mistake-t1")).toBeNull();
  });
});
