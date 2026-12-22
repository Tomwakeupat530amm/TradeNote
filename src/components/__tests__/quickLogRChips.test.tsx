// @vitest-environment jsdom
/** Quick Log: one tap fills the dollar result from the risk in the form. */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { installDomStubs } from "@/test-utils/componentMocks";
import { memoryStorage, createSupabaseMock } from "@/store/__tests__/storeTestHarness";
import type { Account } from "@/store/useAccountStore";

vi.setConfig({ testTimeout: 30_000 });

const mock = vi.hoisted(() => ({
  current: null as null | ReturnType<typeof import("@/store/__tests__/storeTestHarness").createSupabaseMock>,
}));
vi.mock("@/lib/supabase", () => ({
  get supabase() {
    return mock.current!.client;
  },
}));
vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, values?: object) =>
    values ? `${ns}.${key} ${JSON.stringify(values)}` : `${ns}.${key}`,
  useLocale: () => "en",
}));
vi.mock("sonner", async () => {
  const m = await import("@/test-utils/componentMocks");
  return m.sonnerMock(m.createToastSpy());
});
vi.mock("framer-motion", async () => (await import("@/test-utils/componentMocks")).framerMotionMock());
vi.mock("@/i18n/routing", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const acc = (id: string, rules: Record<string, unknown> = {}) =>
  ({ id, name: id.toUpperCase(), initialBalance: 50_000, rules }) as unknown as Account;
const A = acc("a", { defaultRiskValue: 50, defaultRiskType: "$" });
const NO_RISK = acc("a");

let addTrade: ReturnType<typeof vi.fn>;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 80)); });
const rChip = (value: string) => screen.queryByRole("button", { name: `QuickLog.fill_r {"value":"${value}"}` });
const amount = () => document.querySelector<HTMLInputElement>('input[type="number"][placeholder="0.00"]')!;
const risk = () => screen.getByPlaceholderText("Risk.noRiskSet");
const save = async () => {
  fireEvent.click(screen.getByTestId("quicklog-save-and-continue"));
  await settle();
};

async function open(account: Account) {
  const { useAccountStore } = await import("@/store/useAccountStore");
  useAccountStore.setState({ accounts: [account], activeAccountId: "a" });
  const { QuickLogTradeModal } = await import("@/components/QuickLogTradeModal");
  render(<QuickLogTradeModal isOpen onClose={vi.fn()} />);
  await settle();
}

beforeAll(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  mock.current = createSupabaseMock();
  installDomStubs();
});

beforeEach(async () => {
  const { useAuthStore } = await import("@/store/useAuthStore");
  const { useTradeStore } = await import("@/store/useTradeStore");
  addTrade = vi.fn(async () => {});
  useAuthStore.setState({ user: { id: "user-1" } as never });
  useTradeStore.setState({ trades: [], addTrade } as never);
});

describe("Quick Log R chips", () => {
  it("fills amount and sign from the suggested risk, then from a typed one", async () => {
    await open(A);
    expect(document.activeElement).toBe(amount());
    fireEvent.click(rChip("+2R")!);
    expect(amount().value).toBe("100");
    expect(screen.getByText("+2R", { selector: "span" })).toBeTruthy();
    fireEvent.change(risk(), { target: { value: "33.33" } });
    fireEvent.click(rChip("-1R")!);
    expect(amount().value).toBe("33.33");
    expect(screen.getByText("-1R", { selector: "span" })).toBeTruthy();
  });

  it("is hidden without risk", async () => {
    await open(NO_RISK);
    expect(rChip("+1R")).toBeNull();
    fireEvent.change(risk(), { target: { value: "20" } });
    expect(rChip("+1R")).toBeTruthy();
    fireEvent.change(risk(), { target: { value: "" } });
    expect(rChip("+1R")).toBeNull();
  });

  it("saves the same payload as typing", async () => {
    await open(A);
    fireEvent.click(rChip("-1R")!);
    await save();
    fireEvent.change(amount(), { target: { value: "50" } });
    fireEvent.keyDown(amount(), { key: "-" });
    await save();
    const [tapped, typed] = addTrade.mock.calls.map((call) => ({ ...call[0], date: undefined }));
    expect(tapped).toMatchObject({ pnl: -50, riskAmount: 50 });
    expect(tapped).toEqual(typed);
  });
});

describe("Quick Log after a broker match", () => {
  const at = new Date(Date.now() - 3_600_000);
  const matched = acc("a", { brokerMatch: { at: at.toISOString(), balance: 50_400 } });
  const answer = (key: string) => screen.queryByRole("button", { name: `QuickLog.${key}` });

  it("saves only after a choice, dates an included trade before the match and asks again", async () => {
    await open(matched);
    fireEvent.change(amount(), { target: { value: "400" } });
    await save();
    expect(addTrade).not.toHaveBeenCalled();
    fireEvent.click(answer("match_included")!);
    await save();
    expect(addTrade.mock.calls[0][0].date).toBe(new Date(at.getTime() - 1000).toISOString());
    expect(answer("match_included")!.getAttribute("aria-pressed")).toBe("false");
    fireEvent.change(amount(), { target: { value: "400" } });
    fireEvent.click(answer("match_new")!);
    await save();
    expect(new Date(addTrade.mock.calls[1][0].date).getTime()).toBeGreaterThan(at.getTime());
  });

  it("does not ask an account that was never matched", async () => {
    await open(A);
    expect(answer("match_new")).toBeNull();
  });
});
