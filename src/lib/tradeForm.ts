/**
 * The ONE rule set for trade entry/edit (Quick Log, Drawer). Pure: form values in, store input or error code out.
 * The Hard Stop itself stays in the store guard / SQL; here only the locked-day field allow-list is applied.
 */
import { format } from "date-fns";
import { classifyRiskInput, toPositiveNumber } from "@/lib/risk";
import { UNRATED } from "@/lib/psychology";
import { detectSession } from "@/lib/sessionUtils";
import { sanitizeDraftScreenshot } from "@/lib/draftScreenshotHolder";
import { isFieldEditable } from "@/lib/hardStop";
import type { NewTradeInput, Trade, TradeResult, TradeSide, TradeUpdateInput } from "@/store/useTradeStore";

export type PnlSign = "+" | "-";

export interface TradeFormValues {
  asset: string;
  lotSize: string;
  pnl: string;
  pnlSign: PnlSign;
  riskAmount: string;
  /** `input.validity.badInput` of the risk field. */
  riskBadInput?: boolean;
  /** Optional trade direction (patch 111): "Long" | "Short" | null. */
  side?: TradeSide | null;
  /** Optional Gross PnL string; when non-blank, Net PnL = grossPnl - fee + funding. */
  grossPnl?: string;
  /** Optional execution fee/commission string (>= 0; blank = 0). */
  fee?: string;
  /** Optional funding/swap string (+ received, - paid; blank = 0). */
  funding?: string;
  /** datetime-local value; omitted = now (Quick Log). */
  date?: string;
  session?: string;
  setup?: string;
  confluences?: string[];
  emotion?: string;
  mistake?: string;
  notes?: string;
  /** Newly attached `data:image/...`; anything else is never uploaded. */
  screenshot?: string | null;
  /** The user removed the image (edit: deletes the stored one). */
  screenshotRemoved?: boolean;
}

/** An edit must carry every stored field, so an omitted one can never wipe data. */
export type TradeEditValues = TradeFormValues &
  Required<Pick<TradeFormValues, "date" | "session" | "setup" | "confluences" | "emotion" | "mistake" | "notes">>;

export type TradeFormError =
  | "NO_ACCOUNT"
  | "INVALID_ASSET"
  | "INVALID_LOT"
  | "INVALID_PNL"
  | "INVALID_RISK"
  | "INVALID_DATE"
  | "INVALID_COSTS";

export type TradeFormResult<T> = { ok: true; value: T } | { ok: false; error: TradeFormError };

/** Value of a datetime-local input; use it to seed the edit form so an untouched date is detected. */
export function toDateTimeInput(date: Date | string): string {
  return format(new Date(date), "yyyy-MM-dd'T'HH:mm");
}

/** Signed PnL, or null when blank/not a number. A typed minus is a loss whatever the toggle says. */
export function signedPnl(raw: string, sign: PnlSign): number | null {
  const text = raw.trim().replace(",", ".");
  const n = text === "" ? Number.NaN : Number(text);
  if (!Number.isFinite(n)) return null;
  if (n === 0) return 0;
  return sign === "-" || n < 0 ? -Math.abs(n) : n;
}

export function resultOfPnl(pnl: number): TradeResult {
  return pnl > 0 ? "Win" : pnl < 0 ? "Loss" : "Break Even";
}

/** Net PnL from Gross PnL, non-negative fee, and signed funding (+ received / - paid). */
export function computeNetPnlFromCosts(grossPnl: number, fee: number, funding: number): number {
  const raw = grossPnl - fee + funding;
  const rounded = Math.round(raw * 1e6) / 1e6;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function parseOptionalNumber(raw: string | undefined): number | null | "invalid" {
  if (raw === undefined) return null;
  const text = raw.trim().replace(",", ".");
  if (text === "") return null;
  const n = Number(text);
  if (!Number.isFinite(n)) return "invalid";
  return Object.is(n, -0) ? 0 : n;
}

/** Validates and converts the fields that are locked on a Hard Stop day. */
function parseNumbers(v: TradeFormValues) {
  const fail = (error: TradeFormError) => ({ ok: false as const, error });
  const asset = v.asset.toUpperCase().trim();
  if (!asset) return fail("INVALID_ASSET");
  const lotSize = toPositiveNumber(v.lotSize);
  if (lotSize === null) return fail("INVALID_LOT");

  const parsedGross = parseOptionalNumber(v.grossPnl);
  if (parsedGross === "invalid") return fail("INVALID_COSTS");

  let pnl: number | null;
  let grossPnl: number | null = null;
  let fee = 0;
  let funding = 0;
  let hasBreakdown = false;

  if (parsedGross !== null) {
    const parsedFee = parseOptionalNumber(v.fee);
    const parsedFunding = parseOptionalNumber(v.funding);
    if (parsedFee === "invalid" || parsedFunding === "invalid") return fail("INVALID_COSTS");
    fee = parsedFee ?? 0;
    if (fee < 0) return fail("INVALID_COSTS");
    funding = parsedFunding ?? 0;
    grossPnl = parsedGross;
    pnl = computeNetPnlFromCosts(grossPnl, fee, funding);
    hasBreakdown = true;
  } else {
    pnl = signedPnl(v.pnl, v.pnlSign);
    if (pnl === null) return fail("INVALID_PNL");
  }

  if (classifyRiskInput(v.riskAmount, v.riskBadInput) === "invalid") return fail("INVALID_RISK");
  const riskAmount = toPositiveNumber(v.riskAmount);
  const side: TradeSide | null | undefined =
    v.side === "Long" || v.side === "Short" ? v.side : v.side === null ? null : undefined;
  return {
    ok: true as const,
    value: { asset, lotSize, pnl, result: resultOfPnl(pnl), riskAmount, side, grossPnl, fee, funding, hasBreakdown },
  };
}

function tags(v: TradeFormValues) {
  return {
    setup: v.setup || UNRATED,
    confluences: v.confluences ?? [],
    emotion: v.emotion || UNRATED,
    mistake: v.mistake || UNRATED,
    notes: v.notes ?? "",
  };
}

export function buildNewTrade(
  v: TradeFormValues,
  accountId: string | undefined,
  now: Date = new Date(),
): TradeFormResult<NewTradeInput> {
  if (!accountId) return { ok: false, error: "NO_ACCOUNT" };
  const numbers = parseNumbers(v);
  if (!numbers.ok) return numbers;
  const date = v.date === undefined ? now : new Date(v.date);
  if (Number.isNaN(date.getTime())) return { ok: false, error: "INVALID_DATE" };
  const shot = v.screenshotRemoved ? null : sanitizeDraftScreenshot(v.screenshot);
  const { side, grossPnl, fee, funding, hasBreakdown, ...core } = numbers.value;
  return {
    ok: true,
    value: {
      accountId,
      ...core,
      ...tags(v),
      date: date.toISOString(),
      session: v.session || detectSession(date),
      ...(side === "Long" || side === "Short" ? { side } : {}),
      ...(hasBreakdown ? { grossPnl, fee, funding } : {}),
      ...(shot ? { screenshotFile: shot } : {}),
    },
  };
}

/** `locked` = the trade belongs to the Hard Stop locked day: only the allow-list is validated and sent. */
export function buildTradeUpdate(v: TradeEditValues, original: Trade, locked: boolean): TradeFormResult<TradeUpdateInput> {
  const shot = v.screenshotRemoved ? null : (sanitizeDraftScreenshot(v.screenshot) ?? undefined);
  // Keys are omitted rather than set to undefined: the store spreads the patch into its state.
  const always: TradeUpdateInput = { ...tags(v), ...(shot !== undefined ? { screenshotFile: shot } : {}) };
  if (locked) {
    const allowed = Object.entries(always).filter(([field]) => isFieldEditable(field, "locked"));
    return { ok: true, value: Object.fromEntries(allowed) as TradeUpdateInput };
  }
  const numbers = parseNumbers(v);
  if (!numbers.ok) return numbers;
  const date = new Date(v.date);
  if (Number.isNaN(date.getTime())) return { ok: false, error: "INVALID_DATE" };
  // The input has minute precision: re-sending an untouched date would drop the stored seconds.
  const dateChanged = v.date !== toDateTimeInput(original.date);
  const { result, side, grossPnl, fee, funding, hasBreakdown, ...fields } = numbers.value;
  const originalSide = original.side ?? null;
  const sidePatch = side !== undefined && side !== originalSide ? { side } : {};
  const hadOriginalBreakdown =
    original.grossPnl != null || (original.fee ?? 0) !== 0 || (original.funding ?? 0) !== 0;
  const costsPatch = hasBreakdown
    ? { grossPnl, fee, funding }
    : hadOriginalBreakdown
      ? { grossPnl: null, fee: 0, funding: 0 }
      : {};
  return {
    ok: true,
    value: {
      ...fields,
      ...sidePatch,
      ...costsPatch,
      ...always,
      session: v.session,
      // A stored manual result survives edits that leave PnL alone.
      ...(fields.pnl !== original.pnl ? { result } : {}),
      ...(dateChanged ? { date: date.toISOString() } : {}),
    },
  };
}
