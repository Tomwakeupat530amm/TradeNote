/** T10: the one rule set shared by Quick Log and the Drawer (add + edit). Spec: form-parity.md. */
import { describe, it, expect } from "vitest";
import { buildNewTrade, buildTradeUpdate, signedPnl, toDateTimeInput, type TradeEditValues, type TradeFormValues } from "@/lib/tradeForm";
import { UNRATED } from "@/lib/psychology";
import { detectSession } from "@/lib/sessionUtils";
import type { Trade } from "@/store/useTradeStore";

const NOW = new Date("2026-10-05T14:30:45.000Z");
const SHOT = "data:image/webp;base64,AAAA";
const form = (o: Partial<TradeFormValues> = {}): TradeFormValues => ({
  asset: " mnq ", lotSize: "2", pnl: "50", pnlSign: "+", riskAmount: "100", ...o,
});
const created = (o: Partial<TradeFormValues> = {}) => {
  const r = buildNewTrade(form(o), "acc-1", NOW);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
const newError = (o: Partial<TradeFormValues>, accountId: string | undefined = "acc-1") => {
  const r = buildNewTrade(form(o), accountId, NOW);
  return r.ok ? null : r.error;
};

const ORIGINAL: Trade = {
  id: "t-1", accountId: "acc-1", asset: "MNQ", lotSize: 1, pnl: -120, result: "Loss", setup: "My Setup",
  confluences: ["Order Block"], emotion: "Calm", mistake: "None", notes: "n", date: "2026-10-01T10:00:42.000Z",
  riskAmount: 100, rMultiple: -1.2, riskIsEstimated: true, session: "London", checklistResults: { a: true },
};
const edit = (o: Partial<TradeEditValues> = {}): TradeEditValues => ({
  asset: "MNQ", lotSize: "1", pnl: "120", pnlSign: "-", riskAmount: "100", date: toDateTimeInput(ORIGINAL.date),
  session: "London", setup: "My Setup", confluences: ["Order Block"], emotion: "Calm", mistake: "None", notes: "n", ...o,
});
const patch = (o: Partial<TradeEditValues> = {}, locked = false, original = ORIGINAL) => {
  const r = buildTradeUpdate(edit(o), original, locked);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

describe("buildNewTrade", () => {
  it("fills defaults: UNRATED psychology, now, detected session, no checklist or derived fields", () => {
    expect(created()).toEqual({
      accountId: "acc-1", asset: "MNQ", lotSize: 2, pnl: 50, result: "Win", riskAmount: 100,
      setup: UNRATED, confluences: [], emotion: UNRATED, mistake: UNRATED, notes: "",
      date: NOW.toISOString(), session: detectSession(NOW),
    });
  });

  it("keeps the chosen date, session, tags and a data: screenshot", () => {
    const v = created({ date: "2026-10-01T09:15", session: "Asian", setup: "Breakout", emotion: "FOMO",
      mistake: "Chasing", confluences: ["VWAP"], notes: " x ", screenshot: SHOT });
    expect(v).toMatchObject({ date: new Date("2026-10-01T09:15").toISOString(), session: "Asian", setup: "Breakout",
      emotion: "FOMO", mistake: "Chasing", confluences: ["VWAP"], notes: " x ", screenshotFile: SHOT });
  });

  it("derives the session from a chosen date when none is given", () => {
    expect(created({ date: "2026-10-01T09:15" }).session).toBe(detectSession(new Date("2026-10-01T09:15")));
  });

  it("never uploads a non-data: screenshot", () => {
    expect(created({ screenshot: "https://x/signed.png" })).not.toHaveProperty("screenshotFile");
    expect(created({ screenshot: SHOT, screenshotRemoved: true })).not.toHaveProperty("screenshotFile");
  });

  it("result follows the sign; a typed minus is always a loss; zero is never -0", () => {
    expect(created({ pnlSign: "-" })).toMatchObject({ pnl: -50, result: "Loss" });
    expect(created({ pnl: "-50", pnlSign: "+" })).toMatchObject({ pnl: -50, result: "Loss" });
    expect(created({ pnl: "-50", pnlSign: "-" })).toMatchObject({ pnl: -50, result: "Loss" });
    const zero = created({ pnl: "0", pnlSign: "-" });
    expect(Object.is(zero.pnl, 0)).toBe(true);
    expect(zero.result).toBe("Break Even");
    expect(signedPnl("1,5", "-")).toBe(-1.5);
    expect(signedPnl("", "+")).toBeNull();
  });

  it("blank risk is null (no fallback); invalid risk is an error", () => {
    expect(created({ riskAmount: "  " }).riskAmount).toBeNull();
    for (const o of [{ riskAmount: "0" }, { riskAmount: "-5" }, { riskAmount: "abc" }, { riskAmount: "", riskBadInput: true }]) {
      expect(newError(o)).toBe("INVALID_RISK");
    }
  });

  it("rejects missing account, asset, lot, pnl and date", () => {
    expect(buildNewTrade(form(), undefined, NOW)).toEqual({ ok: false, error: "NO_ACCOUNT" });
    expect(newError({ asset: "   " })).toBe("INVALID_ASSET");
    for (const lotSize of ["", "0", "-1", "abc", "1e999"]) expect(newError({ lotSize })).toBe("INVALID_LOT");
    for (const pnl of ["", "abc", "1e999"]) expect(newError({ pnl })).toBe("INVALID_PNL");
    for (const date of ["", "nonsense"]) expect(newError({ date })).toBe("INVALID_DATE");
  });
});

describe("buildTradeUpdate", () => {
  it("sends the full patch without date (unchanged), accountId, checklist or estimated flag", () => {
    expect(patch()).toEqual({
      asset: "MNQ", lotSize: 1, pnl: -120, riskAmount: 100, session: "London",
      setup: "My Setup", confluences: ["Order Block"], emotion: "Calm", mistake: "None", notes: "n",
    });
  });

  it("result is sent only when PnL changed, so a stored manual result survives", () => {
    expect(patch()).not.toHaveProperty("result");
    expect(patch({ pnl: "30", pnlSign: "+" })).toMatchObject({ pnl: 30, result: "Win" });
  });

  it("sends date only when the user changed it", () => {
    expect(patch({ date: "2026-10-02T08:00" }).date).toBe(new Date("2026-10-02T08:00").toISOString());
  });

  it("blank risk clears it with an explicit null", () => {
    expect(patch({ riskAmount: "" })).toHaveProperty("riskAmount", null);
  });

  it("screenshot: keep = absent, replace = data:, remove = null", () => {
    expect(patch()).not.toHaveProperty("screenshotFile");
    expect(patch({ screenshot: "https://x/signed.png" })).not.toHaveProperty("screenshotFile");
    expect(patch({ screenshot: SHOT }).screenshotFile).toBe(SHOT);
    expect(patch({ screenshotRemoved: true }).screenshotFile).toBeNull();
  });

  it("locked day: only the allow-list, even when locked inputs are junk", () => {
    const p = patch({ pnl: "999", lotSize: "0", riskAmount: "-1", asset: "", date: "", notes: "after", screenshotRemoved: true }, true);
    expect(p).toEqual({ setup: "My Setup", confluences: ["Order Block"], emotion: "Calm", mistake: "None",
      notes: "after", screenshotFile: null });
  });

  it("unlocked edit applies the same validation as a new trade", () => {
    const err = (o: Partial<TradeEditValues>) => buildTradeUpdate(edit(o), ORIGINAL, false);
    expect(err({ lotSize: "0" })).toEqual({ ok: false, error: "INVALID_LOT" });
    expect(err({ pnl: "" })).toEqual({ ok: false, error: "INVALID_PNL" });
    expect(err({ riskAmount: "0" })).toEqual({ ok: false, error: "INVALID_RISK" });
    expect(err({ asset: " " })).toEqual({ ok: false, error: "INVALID_ASSET" });
    expect(err({ date: "" })).toEqual({ ok: false, error: "INVALID_DATE" });
  });
});
