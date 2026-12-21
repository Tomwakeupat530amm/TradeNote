// @vitest-environment jsdom
/** The two entry paths (Quick Log, Drawer add/edit) share lib/tradeForm. */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import { installDomStubs } from "@/test-utils/componentMocks";
import { memoryStorage, createSupabaseMock } from "@/store/__tests__/storeTestHarness";
import { toDateTimeInput } from "@/lib/tradeForm";
import type { Trade } from "@/store/useTradeStore";
import type { Account } from "@/store/useAccountStore";

vi.setConfig({ testTimeout: 30_000 });

const mock = vi.hoisted(() => ({
  current: null as null | ReturnType<typeof import("@/store/__tests__/storeTestHarness").createSupabaseMock>,
  toast: null as null | ReturnType<typeof import("@/test-utils/componentMocks").createToastSpy>,
}));
vi.mock("@/lib/supabase", () => ({
  get supabase() {
    return mock.current!.client;
  },
}));
vi.mock("next-intl", async () => (await import("@/test-utils/componentMocks")).nextIntlMock());
vi.mock("sonner", async () => {
  const m = await import("@/test-utils/componentMocks");
  mock.toast = m.createToastSpy();
  return m.sonnerMock(mock.toast);
});
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("@/lib/imageCompressor", () => ({
  processClipboardImage: vi.fn(async () => ({ dataUrl: "data:image/webp;base64,NEW", ratioPercent: 0 })),
}));
vi.mock("@/i18n/routing", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const ACC = { id: "acc-1", name: "A", initialBalance: 50_000, rules: {} } as unknown as Account;
const KEY = "tradenote_drawer_draft_acc-1";
const trade = (o: Partial<Trade> = {}): Trade => ({
  id: "t-1", accountId: "acc-1", asset: "MNQ", lotSize: 1, pnl: -120, result: "Loss", setup: "Breakout",
  confluences: ["Old Conf"], emotion: "Old Mood", mistake: "Old Slip", notes: "n", session: "London",
  date: "2020-01-02T10:00:42.000Z", riskAmount: 100, rMultiple: -1.2, riskIsEstimated: true,
  screenshotPath: "user-1/a.webp", ...o,
});

const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const form = () => document.querySelector("#drawer-trade-form")!;
const psych = () => fireEvent.click(screen.getAllByText("SlideOverDrawer.tab_psychology")[0]);
const dateInput = () => document.querySelector('input[type="datetime-local"]') as HTMLInputElement;
const numberInputs = () => document.querySelectorAll<HTMLInputElement>('#drawer-trade-form input[type="number"]');
let updateTrade: ReturnType<typeof vi.fn>;
let addTrade: ReturnType<typeof vi.fn>;

const drawer = async (props: { isOpen?: boolean; tradeToEdit?: Trade | null } = {}) => {
  const { TradeSlideOverDrawer } = await import("@/components/TradeSlideOverDrawer");
  const el = (p: typeof props) => (
    <TradeSlideOverDrawer isOpen={p.isOpen ?? true} onClose={vi.fn()} onSaved={vi.fn()} tradeToEdit={p.tradeToEdit} />
  );
  const r = render(el(props));
  await settle();
  return { ...r, update: async (p: typeof props) => { r.rerender(el(p)); await settle(); } };
};
const save = async (spy: ReturnType<typeof vi.fn>) => {
  fireEvent.submit(form());
  await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
};
const patch = () => updateTrade.mock.calls[0][1] as Record<string, unknown>;

beforeAll(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  mock.current = createSupabaseMock();
  installDomStubs();
});

beforeEach(async () => {
  localStorage.clear();
  mock.toast?.error.mockClear();
  const { useAuthStore } = await import("@/store/useAuthStore");
  const { usePreferenceStore } = await import("@/store/usePreferenceStore");
  const { useAccountStore } = await import("@/store/useAccountStore");
  const { useTradeStore } = await import("@/store/useTradeStore");
  updateTrade = vi.fn(async () => {});
  addTrade = vi.fn(async () => {});
  useAuthStore.setState({ user: { id: "user-1" } as never });
  usePreferenceStore.setState({
    preferences: { timezone: "UTC", psychologyTags: ["My Mood"], mistakeTags: ["My Slip"], confluenceTags: ["My Conf"] } as never,
    prefsLoaded: true,
  });
  useAccountStore.setState({ accounts: [ACC], activeAccountId: "acc-1" });
  useTradeStore.setState({ trades: [], updateTrade, addTrade } as never);
});

describe("Drawer edit", () => {
  it("offers the user's tags, keeps unknown saved values, untouched save changes nothing", async () => {
    await drawer({ tradeToEdit: trade() });
    psych();
    for (const v of ["My Mood", "Old Mood", "My Slip", "Old Slip"]) {
      expect(document.querySelector(`option[value="${v}"]`)).not.toBeNull();
    }
    expect(screen.getByText("My Conf")).toBeInTheDocument();
    expect(screen.getByText("Old Conf")).toBeInTheDocument();
    await save(updateTrade);
    expect(patch()).toMatchObject({
      emotion: "Old Mood", mistake: "Old Slip", confluences: ["Old Conf"], session: "London",
      pnl: -120, lotSize: 1, riskAmount: 100,
    });
    for (const k of ["date", "riskIsEstimated", "checklistResults", "screenshotFile"]) expect(patch()).not.toHaveProperty(k);
  });

  it("keeps a session value outside the known list", async () => {
    await drawer({ tradeToEdit: trade({ session: "Sydney" }) });
    await save(updateTrade);
    expect(patch().session).toBe("Sydney");
  });

  it("replaces the image with the new data: URL", async () => {
    await drawer({ tradeToEdit: trade() });
    psych();
    const file = new File(["x"], "a.png", { type: "image/png" });
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
    await settle();
    await save(updateTrade);
    expect(patch().screenshotFile).toBe("data:image/webp;base64,NEW");
  });

  it("removes the image with null", async () => {
    await drawer({ tradeToEdit: trade() });
    psych();
    fireEvent.click(screen.getByText("SlideOverDrawer.remove_screenshot"));
    await save(updateTrade);
    expect(patch().screenshotFile).toBeNull();
  });

  it.each([
    [0, "0", "SlideOverDrawer.err_lot_size_positive"],
    [0, "-1", "SlideOverDrawer.err_lot_size_positive"],
    [1, "", "SlideOverDrawer.err_invalid_pnl"],
  ])("rejects bad number (field %i = %j)", async (index, value, message) => {
    await drawer({ tradeToEdit: trade() });
    fireEvent.change(numberInputs()[index], { target: { value } });
    fireEvent.submit(form());
    await settle();
    expect(mock.toast!.error).toHaveBeenCalledWith(message);
    expect(updateTrade).not.toHaveBeenCalled();
  });

  it("accepts 0.001 lot and a typed minus under the + sign is a loss", async () => {
    await drawer({ tradeToEdit: trade({ pnl: 10, result: "Win" }) });
    expect(numberInputs()[0].step).toBe("any");
    fireEvent.change(numberInputs()[0], { target: { value: "0.001" } });
    fireEvent.change(numberInputs()[1], { target: { value: "-50" } });
    await save(updateTrade);
    expect(patch()).toMatchObject({ lotSize: 0.001, pnl: -50, result: "Loss" });
  });

  it("never reads or writes the new-trade draft", async () => {
    const draft = JSON.stringify({ asset: "DRAFT", notes: "draft-note" });
    localStorage.setItem(KEY, draft);
    await drawer({ tradeToEdit: trade() });
    expect(screen.getByDisplayValue("MNQ")).toBeInTheDocument();
    fireEvent.change(numberInputs()[1], { target: { value: "7" } });
    await settle(500);
    await save(updateTrade);
    expect(localStorage.getItem(KEY)).toBe(draft);
  });
});

describe("Drawer new trade after an edit", () => {
  it("a restored draft does not keep the previous date, session, risk or setup", async () => {
    const r = await drawer({ tradeToEdit: trade({ setup: "Reversal", riskAmount: 777 }) });
    await r.update({ isOpen: false });
    localStorage.setItem(KEY, JSON.stringify({ asset: "NQ" }));
    const before = toDateTimeInput(new Date());
    await r.update({ isOpen: true, tradeToEdit: null });
    expect([before, toDateTimeInput(new Date())]).toContain(dateInput().value);
    await save(addTrade);
    const { detectSession } = await import("@/lib/sessionUtils");
    const sent = addTrade.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.asset).toBe("NQ");
    expect(sent.session).toBe(detectSession(new Date(dateInput()?.value || before)));
    expect(sent.riskAmount).toBeNull();
    expect(sent.setup).toBe("Unrated");
  });
});

describe("Drawer draft", () => {
  it("keeps a cleared risk and a hand-picked date after close and reopen", async () => {
    const { useAccountStore } = await import("@/store/useAccountStore");
    useAccountStore.setState({ accounts: [{ ...ACC, rules: { defaultRiskValue: 250 } } as Account] });
    const r = await drawer();
    expect((document.querySelector('input[min="0"]') as HTMLInputElement).value).not.toBe("");
    fireEvent.change(document.querySelector('input[min="0"]')!, { target: { value: "" } });
    fireEvent.change(dateInput(), { target: { value: "2020-03-04T09:30" } });
    await settle(500);
    await r.update({ isOpen: false });
    await r.update({ isOpen: true });
    expect(dateInput().value).toBe("2020-03-04T09:30");
    expect((document.querySelector('input[min="0"]') as HTMLInputElement).value).toBe("");
  });
});

describe("Quick Log", () => {
  it("never sends checklistResults and rejects a blank asset", async () => {
    const { QuickLogTradeModal } = await import("@/components/QuickLogTradeModal");
    const { container } = render(<QuickLogTradeModal isOpen onClose={vi.fn()} />);
    const asset = screen.getByDisplayValue("MNQ");
    fireEvent.change(asset, { target: { value: "  " } });
    fireEvent.submit(container.querySelector("form")!);
    await settle();
    expect(mock.toast!.error).toHaveBeenCalledWith("QuickLog.invalid_asset");
    expect(addTrade).not.toHaveBeenCalled();
    fireEvent.change(asset, { target: { value: "es" } });
    fireEvent.submit(container.querySelector("form")!);
    await waitFor(() => expect(addTrade).toHaveBeenCalledTimes(1));
    expect(addTrade.mock.calls[0][0]).not.toHaveProperty("checklistResults");
  });

  it("Save & Add Another submits trade, keeps modal open, preserves asset/side/lot/risk, resets pnl/notes/screenshot, and refocuses PnL", async () => {
    const { QuickLogTradeModal } = await import("@/components/QuickLogTradeModal");
    const onClose = vi.fn();
    const { container } = render(<QuickLogTradeModal isOpen onClose={onClose} />);

    const assetInput = screen.getByDisplayValue("MNQ") as HTMLInputElement;
    const nums = container.querySelectorAll<HTMLInputElement>('input[type="number"][step="any"]');
    const pnlInput = nums[0];
    const lotInput = nums[1];
    const riskInput = nums[2];
    const notesInput = container.querySelector("textarea") as HTMLTextAreaElement;

    fireEvent.change(assetInput, { target: { value: "NQ" } });
    fireEvent.click(screen.getByRole("button", { name: "QuickLog.side_short" }));
    fireEvent.click(screen.getByRole("button", { name: "QuickLog.loss_btn" }));
    fireEvent.change(pnlInput, { target: { value: "225" } });
    fireEvent.change(lotInput, { target: { value: "2" } });
    fireEvent.change(riskInput, { target: { value: "150" } });
    fireEvent.change(notesInput, { target: { value: "first scalp" } });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [new File(["img"], "chart.png", { type: "image/png" })] } });
    await waitFor(() => expect(screen.getByAltText("QuickLog.screenshotAlt")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("quicklog-save-and-continue"));
    await waitFor(() => expect(addTrade).toHaveBeenCalledTimes(1));

    expect(addTrade.mock.calls[0][0]).toMatchObject({
      asset: "NQ",
      side: "Short",
      lotSize: 2,
      riskAmount: 150,
      pnl: -225,
      notes: "first scalp",
      screenshotFile: "data:image/webp;base64,NEW",
    });

    // Modal stays open
    expect(onClose).not.toHaveBeenCalled();

    // Preserved fields for rapid sequential entry
    expect(assetInput.value).toBe("NQ");
    expect(lotInput.value).toBe("2");
    expect(riskInput.value).toBe("150");
    expect(screen.getByRole("button", { name: "QuickLog.side_short" }).className).toContain("rose");

    // Reset trade-specific fields
    expect(pnlInput.value).toBe("0");
    expect(screen.getByText("+$")).toBeInTheDocument();
    expect(notesInput.value).toBe("");
    expect(screen.queryByAltText("QuickLog.screenshotAlt")).toBeNull();

    // PnL input is refocused for immediate next entry
    await settle();
    expect(document.activeElement).toBe(pnlInput);
  });

  it("Save & Add Another preserves all entered values when save fails", async () => {
    const { SaveTradeError, useTradeStore } = await import("@/store/useTradeStore");
    const failingAdd = vi.fn(async () => {
      throw new SaveTradeError("DB boom");
    });
    useTradeStore.setState({ addTrade: failingAdd } as never);

    const { QuickLogTradeModal } = await import("@/components/QuickLogTradeModal");
    const onClose = vi.fn();
    const { container } = render(<QuickLogTradeModal isOpen onClose={onClose} />);
    const pnlInput = container.querySelectorAll<HTMLInputElement>('input[type="number"][step="any"]')[0];
    const notesInput = container.querySelector("textarea") as HTMLTextAreaElement;

    fireEvent.change(pnlInput, { target: { value: "99" } });
    fireEvent.change(notesInput, { target: { value: "keep-after-error" } });
    fireEvent.click(screen.getByTestId("quicklog-save-and-continue"));

    await waitFor(() => expect(mock.toast!.error).toHaveBeenCalled());
    expect(onClose).not.toHaveBeenCalled();
    expect(pnlInput.value).toBe("99");
    expect(notesInput.value).toBe("keep-after-error");
  });
});

describe("TradeDetailsModal", () => {
  it("hands the trade to the page for editing in the Drawer", async () => {
    const TradeDetailsModal = (await import("@/components/TradeDetailsModal")).default;
    const onEdit = vi.fn();
    const t = trade({ screenshotPath: undefined });
    render(<TradeDetailsModal isOpen onClose={vi.fn()} onEdit={onEdit} trade={t} />);
    fireEvent.click(screen.getByText("TradeDetailsModal.edit_trade"));
    expect(onEdit).toHaveBeenCalledWith(t);
  });
});
