import { detectSession } from "@/lib/sessionUtils";
import { UNRATED } from "@/lib/psychology";
import { computeNetPnlFromCosts, resultOfPnl } from "@/lib/tradeForm";
import type { NewTradeInput, TradeSide } from "@/store/useTradeStore";
import { bulenoxRoundTurnFee } from "./bulenoxFees";
import { parseCsv, type CsvDelimiter } from "./csvParser";

export type CsvAdapterId =
  | "topstepx"
  | "tradovate"
  | "rithmic"
  | "mt5"
  | "better_vest"
  | "vest_fills"
  | "generic";

export const CSV_ADAPTER_IDS: readonly CsvAdapterId[] = [
  "topstepx",
  "tradovate",
  "rithmic",
  "mt5",
  "better_vest",
  "vest_fills",
  "generic",
] as const;

export interface GenericColumnMapping {
  date: string;
  asset: string;
  netPnl?: string;
  grossPnl?: string;
  side?: string;
  lotSize?: string;
  fee?: string;
  funding?: string;
  riskAmount?: string;
  notes?: string;
  externalId?: string;
}

export interface ParseAdapterOptions {
  accountId: string;
  /** Default null = Unrated. Only set when the user explicitly opts in via UI. */
  fallbackRiskAmount?: number | null;
  /** Column mapping used when adapter === "generic". */
  columnMapping?: Partial<GenericColumnMapping>;
  /** IANA zone of times written without an offset. Omitted = read them as UTC. */
  sourceTimeZone?: string;
  /** Tradovate files without a fee column: add Bulenox round-turn fees. */
  applyBulenoxFees?: boolean;
  /** External IDs already stored for the account; used to match Tradovate fills. */
  existingExternalIds?: Iterable<string>;
  /**
   * Which source accounts share one count of identical rows without a broker ID. Default: each
   * source account counts alone, so IDs do not depend on the order of accounts in the file.
   */
  idScope?: (sourceAccount: string) => string;
}

export interface CsvAccountHint {
  accountName?: string;
  accountPlan?: string;
  initialBalanceGuess?: number;
  firmHint?: string;
}

export interface ImportAccountMismatchTarget {
  name: string;
  type?: string | null;
  initialBalance: number;
}

export interface ImportAccountMismatch {
  reasons: Array<"balance" | "firm">;
  detectedBalance?: number;
  accountBalance: number;
  detectedFirm?: string;
  accountFirm?: string;
  accountPlan?: string;
  accountName?: string;
}

/** `sourceAccount` = the file's account column. Import window only, never saved. */
export type ImportedTrade = NewTradeInput & { sourceAccount?: string };

const ACCOUNT_COLUMNS = ["Account", "Account Name", "AccountName", "Account ID"];

export interface ParsedCsvImport {
  adapter: CsvAdapterId;
  detectedAdapter: CsvAdapterId;
  headers: string[];
  delimiter: CsvDelimiter;
  trades: ImportedTrade[];
  skippedRows: number;
  openFillsCount: number;
  openFillsSymbols: string[];
  totals: {
    grossPnl: number;
    fee: number;
    funding: number;
    netPnl: number;
  };
  accountHint?: CsvAccountHint;
  /** Time of the first trade whose file time has no zone; absent when every time is zoned. */
  zonelessSample?: string;
  /** Tradovate only: the file has no fee column, so the Bulenox table may fill it. */
  missingFeeColumn?: boolean;
  unknownFeeSymbols?: string[];
}

function round2(n: number): number {
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

function round6(n: number): number {
  const r = Math.round(n * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

function roundQty(n: number): number {
  return round6(n);
}

/** Normalize header key to lowercase alphanumeric only for tolerant matching. */
function normKey(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function buildHeaderLookup(headers: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const h of headers) {
    const k = normKey(h);
    if (k && !map.has(k)) map.set(k, h);
  }
  return map;
}

function pickCell(
  row: Record<string, string>,
  lookup: Map<string, string>,
  candidates: readonly string[],
): string {
  for (const cand of candidates) {
    const exact = row[cand];
    if (exact !== undefined && exact !== "") return exact;
    const mapped = lookup.get(normKey(cand));
    if (mapped !== undefined && row[mapped] !== undefined && row[mapped] !== "") {
      return row[mapped];
    }
  }
  return "";
}

/**
 * Parses numbers from US/EU broker CSVs: handles $, €, £, USD/USDT, spaces,
 * accounting negatives `($125.00)`, US thousands `1,250.50`, and EU decimals `-120,50` / `1.250,50`.
 */
export function parseBrokerNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  let text = raw.trim();
  if (!text || text === "-" || text === "--" || /^n\/?a$/i.test(text)) return null;

  let negative = false;
  text = text.replace(/[$€£¥]/g, "").replace(/\b(USD|USDT|USDC|EUR)\b/gi, "").replace(/\s+/g, "");
  if (!text) return null;

  if (text.startsWith("(") && text.endsWith(")")) {
    negative = true;
    text = text.slice(1, -1).trim();
  }
  if (!text) return null;

  if (text.startsWith("+")) text = text.slice(1);
  if (text.startsWith("-")) {
    negative = !negative;
    text = text.slice(1);
  }

  const hasComma = text.includes(",");
  const hasDot = text.includes(".");
  if (hasComma && hasDot) {
    if (text.lastIndexOf(",") > text.lastIndexOf(".")) {
      // EU: 1.250,50
      text = text.replace(/\./g, "").replace(",", ".");
    } else {
      // US: 1,250.50
      text = text.replace(/,/g, "");
    }
  } else if (hasComma) {
    if (/^\d{1,3}(,\d{3})+$/.test(text)) {
      // US thousands: 1,250 or 1,250,000
      text = text.replace(/,/g, "");
    } else {
      // EU decimal: 120,50 or 0,25
      text = text.replace(",", ".");
    }
  }

  const num = Number(text);
  if (!Number.isFinite(num)) return null;
  const signed = negative ? -num : num;
  return Object.is(signed, -0) ? 0 : signed;
}

/**
 * Parses common broker date strings into ISO-8601 UTC strings:
 * - ISO 8601 (`2026-10-15T14:30:00Z`, `2026-10-15 14:30:00`)
 * - MT4/MT5 dot format (`2026.10.15 14:30:00` or `2026.10.15 14:30`)
 * - US slash format (`10/15/2026 14:30:00`, `10/15/2026 2:30:00 PM`, `10/15/2026 14:30:00 -05:00`)
 * - Unix epoch seconds (10 digits) or milliseconds (13 digits)
 */
export function parseBrokerDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const text = raw.trim();
  if (!text) return null;

  // Unix timestamp (seconds or ms)
  if (/^\d{10}$/.test(text)) {
    const d = new Date(Number(text) * 1000);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (/^\d{13}$/.test(text)) {
    const d = new Date(Number(text));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  // MT4/MT5: YYYY.MM.DD HH:mm[:ss]
  const mtMatch = /^(\d{4})\.(\d{2})\.(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (mtMatch) {
    const [, y, mo, da, hh = "00", mm = "00", ss = "00"] = mtMatch;
    const d = new Date(`${y}-${mo}-${da}T${hh}:${mm}:${ss}Z`);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  // ISO-like YYYY-MM-DD HH:mm[:ss] without TZ -> treat as UTC for deterministic parsing
  const isoSpaceMatch = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/.exec(text);
  if (isoSpaceMatch) {
    const d = new Date(`${isoSpaceMatch[1]}T${isoSpaceMatch[2]}Z`);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  // YYYY-MM-DD date only
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const d = new Date(`${text}T00:00:00Z`);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  // US MM/DD/YYYY [HH:mm[:ss]] [AM|PM] [offset]
  const usMatch =
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?(?:\s*([+-]\d{2}:?\d{2}|Z))?)?$/i.exec(
      text,
    );
  if (usMatch) {
    const [, mStr, dStr, yStr, hStr = "0", minStr = "0", secStr = "0", ampm, tz] = usMatch;
    let hour = Number(hStr);
    if (ampm) {
      const upper = ampm.toUpperCase();
      if (upper === "PM" && hour < 12) hour += 12;
      if (upper === "AM" && hour === 12) hour = 0;
    }
    const pad = (n: number) => String(n).padStart(2, "0");
    const tzPart = tz ? (tz === "Z" ? "Z" : tz.includes(":") ? tz : `${tz.slice(0, 3)}:${tz.slice(3)}`) : "Z";
    const iso = `${yStr}-${pad(Number(mStr))}-${pad(Number(dStr))}T${pad(hour)}:${pad(Number(minStr))}:${pad(Number(secStr))}${tzPart}`;
    const parsed = new Date(iso);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  // Fallback native Date.parse (handles full RFC/ISO with offsets)
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

const TZ_PARTS_CACHE = new Map<string, Intl.DateTimeFormat>();

function getTzPartsFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = TZ_PARTS_CACHE.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    TZ_PARTS_CACHE.set(timeZone, fmt);
  }
  return fmt;
}

/** Returns (wall-clock interpreted as UTC) - (actual UTC epoch ms) for an instant in `timeZone`. */
function getTimeZoneOffsetMs(epochMs: number, timeZone: string): number {
  const parts = getTzPartsFormatter(timeZone).formatToParts(new Date(epochMs));
  let year = 0;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of parts) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
    else if (part.type === "hour") hour = Number(part.value) % 24;
    else if (part.type === "minute") minute = Number(part.value);
    else if (part.type === "second") second = Number(part.value);
  }
  const asUtcSecMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const actualSecMs = Math.floor(epochMs / 1000) * 1000;
  return asUtcSecMs - actualSecMs;
}

/**
 * Parses a naive wall-clock timestamp in a specific IANA timezone (e.g. `America/New_York`)
 * into an ISO-8601 UTC string, respecting EST/EDT and DST boundaries.
 * Strings with an explicit timezone (`Z` or `±HH:MM`) are parsed directly.
 */
export function parseDateInTimeZone(raw: string | undefined, timeZone: string): string | null {
  if (!raw) return null;
  const text = raw.trim();
  if (!text) return null;

  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const d = new Date(text);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  const isoMatch =
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?$/.exec(text);
  if (!isoMatch) return null;

  const year = Number(isoMatch[1]);
  const month = Number(isoMatch[2]);
  const day = Number(isoMatch[3]);
  const hour = Number(isoMatch[4] ?? "0");
  const minute = Number(isoMatch[5] ?? "0");
  const second = Number(isoMatch[6] ?? "0");
  const ms = isoMatch[7] ? Number(isoMatch[7].padEnd(3, "0").slice(0, 3)) : 0;

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  const calCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calCheck.getUTCFullYear() !== year ||
    calCheck.getUTCMonth() !== month - 1 ||
    calCheck.getUTCDate() !== day
  ) {
    return null;
  }

  try {
    const targetWallMs = Date.UTC(year, month - 1, day, hour, minute, second, ms);
    const offset1 = getTimeZoneOffsetMs(targetWallMs, timeZone);
    const candidate1 = targetWallMs - offset1;
    const offset2 = getTimeZoneOffsetMs(candidate1, timeZone);
    const utcMs = targetWallMs - offset2;
    const result = new Date(utcMs);
    return Number.isNaN(result.getTime()) ? null : result.toISOString();
  } catch {
    return null;
  }
}

const ZONELESS_TIME =
  /^(?:\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?|\d{4}\.\d{2}\.\d{2}[ T]\d{2}:\d{2}(?::\d{2})?|\d{1,2}\/\d{1,2}\/\d{4}\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:AM|PM))?)$/i;

interface BrokerTime {
  iso: string;
  /** Fingerprint part: the raw text for zone-less times, so the chosen zone never changes the ID. */
  key: string;
}

/** Instants read from zone-less text during the current `parseCsvImport` run (it is synchronous). */
const zonelessInstants = new Set<string>();

function readTime(raw: string, timeZone?: string): BrokerTime | null {
  const text = raw.trim();
  let iso = parseBrokerDate(text);
  if (!iso) return null;
  const zoneless = ZONELESS_TIME.test(text);
  // parseBrokerDate read the wall clock as UTC; re-read that same wall clock in the file's zone.
  if (zoneless && timeZone) iso = parseDateInTimeZone(iso.slice(0, -1), timeZone) ?? iso;
  if (zoneless) zonelessInstants.add(iso);
  return { iso, key: zoneless ? text : iso };
}

export function parseBrokerSide(raw: string | undefined): TradeSide | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (s === "long" || s === "buy" || s === "b" || s === "bid" || s.startsWith("buy ") || s.startsWith("long ")) {
    return "Long";
  }
  if (s === "short" || s === "sell" || s === "s" || s === "ask" || s.startsWith("sell ") || s.startsWith("short ")) {
    return "Short";
  }
  return null;
}

export function normalizeAssetSymbol(raw: string): string {
  return raw.trim().replace(/^\/+/, "").toUpperCase();
}

/** Dual 32-bit FNV-1a hash -> 16-char deterministic hex fingerprint (sync, works in Node & browser). */
export function fnv1aHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function buildExternalId(
  prefix: string,
  explicitId: string | null | undefined,
  fingerprintParts: readonly (string | number | null | undefined)[],
  occurrenceMap: Map<string, number>,
  scope = "",
): string {
  const cleaned = explicitId?.trim();
  if (cleaned) {
    return `${prefix}:${cleaned}`;
  }
  const baseKey = fingerprintParts.map((p) => (p === null || p === undefined ? "" : String(p))).join("|");
  // The scope only separates the counting; it is not part of the hash.
  const countKey = scope ? `${scope}\u0000${baseKey}` : baseKey;
  const count = occurrenceMap.get(countKey) ?? 0;
  occurrenceMap.set(countKey, count + 1);
  return `${prefix}:${fnv1aHex(`${baseKey}#${count}`)}`;
}

function resolveRisk(
  csvRiskRaw: string,
  fallbackRiskAmount: number | null | undefined,
  precision: 2 | 6 = 2,
): number | null {
  const roundMoney = precision === 6 ? round6 : round2;
  const parsed = parseBrokerNumber(csvRiskRaw);
  if (parsed !== null && parsed > 0) return roundMoney(parsed);
  if (fallbackRiskAmount != null && Number.isFinite(fallbackRiskAmount) && fallbackRiskAmount > 0) {
    return roundMoney(fallbackRiskAmount);
  }
  return null;
}

/** Rows with no source account have no scope: counted over the whole file. */
function idScopeOf(options: ParseAdapterOptions, sourceAccount: string): string {
  const name = sourceAccount.trim();
  return options.idScope ? options.idScope(name) : name;
}

function finalizeTrade(params: {
  accountId: string;
  asset: string;
  date: string;
  side: TradeSide | null;
  lotSize: number;
  pnl: number;
  grossPnl: number | null;
  fee: number;
  funding: number;
  riskAmount: number | null;
  notes: string;
  externalId: string;
  precision?: 2 | 6;
  sourceAccount?: string;
}): ImportedTrade {
  const roundMoney = params.precision === 6 ? round6 : round2;
  const netPnl = roundMoney(params.pnl);
  const fee = roundMoney(Math.max(0, params.fee));
  const funding = roundMoney(params.funding);
  const grossPnl = params.grossPnl != null ? roundMoney(params.grossPnl) : null;
  const lotSize = params.lotSize > 0 ? roundQty(params.lotSize) : 1;

  return {
    accountId: params.accountId,
    asset: normalizeAssetSymbol(params.asset),
    lotSize,
    pnl: netPnl,
    result: resultOfPnl(netPnl),
    setup: UNRATED,
    confluences: [],
    emotion: UNRATED,
    mistake: UNRATED,
    notes: params.notes.trim(),
    date: params.date,
    session: detectSession(params.date),
    riskAmount: params.riskAmount,
    side: params.side,
    grossPnl,
    fee,
    funding,
    externalId: params.externalId,
    ...(params.sourceAccount?.trim() ? { sourceAccount: params.sourceAccount.trim() } : {}),
  };
}

/**
 * Automatically detects the most likely broker/platform CSV adapter from the column headers.
 * Falls back to `"generic"` when no specific firm signature matches.
 */
export function detectCsvAdapter(headers: readonly string[]): CsvAdapterId {
  const keys = new Set(headers.map(normKey));
  const has = (...names: string[]) => names.some((n) => keys.has(normKey(n)));

  // 1. TopstepX / ProjectX
  if (has("ContractName") && (has("EnteredAt", "ExitedAt", "TradeDay") || has("TradeDuration"))) {
    return "topstepx";
  }

  // 2. Tradovate Performance / Orders
  if (
    (has("buyFillId") && has("sellFillId")) ||
    (has("symbol") && has("buyPrice") && has("sellPrice") && has("pnl"))
  ) {
    return "tradovate";
  }

  // 3. MetaTrader 4 / 5 History
  if (
    has("Symbol", "Item") &&
    has("Profit") &&
    (has("Swap") || (has("Position") && has("Volume")))
  ) {
    return "mt5";
  }

  // 4. Bulenox / Rithmic / NinjaTrader
  if (
    (has("Instrument") && (has("Market pos.", "Exit time", "Trade number"))) ||
    (has("Realized P&L", "Closed P&L") && has("Symbol", "Instrument"))
  ) {
    return "rithmic";
  }

  // 5. Better Vest closed-trades CSV (must precede raw vest_fills and generic)
  if (
    (has("close_time_utc", "close_time_et") &&
      has("trade_id") &&
      has("net", "gross") &&
      has("display", "symbol")) ||
    (has("vest_day") && has("entry_price") && has("exit_price") && has("trade_id"))
  ) {
    return "better_vest";
  }

  // 6. Vest Markets raw fills
  if (
    has("symbol", "market") &&
    has("side") &&
    has("price", "fillPrice", "execPrice") &&
    has("qty", "size", "quantity", "amount") &&
    (has("fillId", "fill_id", "orderId", "tradeId", "id") || has("fee", "funding", "fundingFee"))
  ) {
    return "vest_fills";
  }

  return "generic";
}

/** Infers reasonable default column selections for the Generic adapter from headers. */
export function inferGenericMapping(headers: readonly string[]): Partial<GenericColumnMapping> {
  const lookup = buildHeaderLookup(headers);
  const find = (...candidates: string[]): string | undefined => {
    for (const c of candidates) {
      const hit = lookup.get(normKey(c));
      if (hit) return hit;
    }
    return undefined;
  };

  return {
    date: find(
      "close_time_utc",
      "Close Time UTC",
      "close_time_et",
      "Date",
      "Close Time",
      "Exit Time",
      "ExitedAt",
      "Time",
      "Timestamp",
      "CreatedAt",
    ),
    asset: find(
      "Asset",
      "Symbol",
      "Instrument",
      "Contract",
      "ContractName",
      "Market",
      "Item",
      "Ticker",
      "display",
    ),
    netPnl: find("Net PnL", "Net Profit", "PnL", "P&L", "Profit", "Realized PnL", "Realized P&L", "Net"),
    grossPnl: find("Gross PnL", "Gross Profit", "Gross"),
    side: find("Side", "Direction", "Type", "Market pos.", "B/S", "Action"),
    lotSize: find("Lot Size", "Lots", "Qty", "Quantity", "Size", "Volume", "Contracts"),
    fee: find("Fee", "Fees", "Commission", "Commissions"),
    funding: find("Funding", "Swap", "Funding Fee"),
    riskAmount: find("Risk ($)", "Risk Amount", "risk_usd", "Risk USD", "Risk", "Initial Risk"),
    notes: find("Notes", "note", "Note", "Comment", "Comments", "Memo"),
    externalId: find("External ID", "Trade ID", "Order ID", "Id", "Ticket", "Position", "Deal"),
  };
}

function parseTopstepX(
  headers: readonly string[],
  rows: readonly Record<string, string>[],
  options: ParseAdapterOptions,
): { trades: NewTradeInput[]; skippedRows: number } {
  const lookup = buildHeaderLookup(headers);
  const occ = new Map<string, number>();
  const trades: NewTradeInput[] = [];
  let skippedRows = 0;

  for (const row of rows) {
    const asset = pickCell(row, lookup, ["ContractName", "Symbol", "Contract"]);
    const time = readTime(
      pickCell(row, lookup, ["ExitedAt", "EnteredAt", "TradeDay", "Date"]),
      options.sourceTimeZone,
    );
    const dateIso = time?.iso;
    const rawPnl = parseBrokerNumber(pickCell(row, lookup, ["PnL", "GrossPnL", "Profit"]));
    const explicitNet = parseBrokerNumber(pickCell(row, lookup, ["NetPnL", "Net PnL", "NetProfit"]));

    if (!asset || !time || !dateIso || (rawPnl === null && explicitNet === null)) {
      skippedRows += 1;
      continue;
    }

    const fees = Math.abs(parseBrokerNumber(pickCell(row, lookup, ["Fees", "Fee"])) ?? 0);
    const commissions = Math.abs(
      parseBrokerNumber(pickCell(row, lookup, ["Commissions", "Commission"])) ?? 0,
    );
    const totalFee = round2(fees + commissions);

    let grossPnl: number | null;
    let netPnl: number;
    if (explicitNet !== null) {
      netPnl = explicitNet;
      grossPnl = rawPnl !== null ? rawPnl : totalFee > 0 ? round2(explicitNet + totalFee) : null;
    } else {
      grossPnl = rawPnl as number;
      netPnl = computeNetPnlFromCosts(grossPnl, totalFee, 0);
    }

    const side = parseBrokerSide(pickCell(row, lookup, ["Type", "Side", "Direction"]));
    const lotSize = parseBrokerNumber(pickCell(row, lookup, ["Size", "Qty", "Quantity"])) ?? 1;
    const riskAmount = resolveRisk(
      pickCell(row, lookup, ["Risk", "RiskAmount", "Risk ($)"]),
      options.fallbackRiskAmount,
    );
    const notes = pickCell(row, lookup, ["Notes", "Comment"]);
    const rawId = pickCell(row, lookup, ["Id", "TradeId", "OrderId"]);
    const externalId = buildExternalId(
      "topstepx",
      rawId,
      [time.key, normalizeAssetSymbol(asset), side, lotSize, netPnl.toFixed(4), totalFee.toFixed(4)],
      occ,
      idScopeOf(options, pickCell(row, lookup, ACCOUNT_COLUMNS)),
    );

    trades.push(
      finalizeTrade({
        accountId: options.accountId,
        sourceAccount: pickCell(row, lookup, ACCOUNT_COLUMNS),
        asset,
        date: dateIso,
        side,
        lotSize,
        pnl: netPnl,
        grossPnl,
        fee: totalFee,
        funding: 0,
        riskAmount,
        notes,
        externalId,
      }),
    );
  }

  return { trades, skippedRows };
}

interface TradovateRow {
  symbol: string;
  buyFillId: string;
  sellFillId: string;
  time: BrokerTime;
  side: TradeSide | null;
  lotSize: number;
  rawPnl: number;
  fee: number;
  riskAmount: number | null;
  notes: string;
  explicitId: string;
  sourceAccount: string;
  /** Fill list of an already imported trade that holds both fills of this row. */
  storedFills?: string;
}

const TRADOVATE_ID_PREFIX = "tradovate:";

/**
 * One trade per position: rows of a symbol that share a buy or sell fill are joined.
 * The ID lists the fill IDs (`tradovate:111-222-333`), so a later file that covers more fills of
 * the same position is matched against it: rows whose two fills are both in a stored trade keep
 * that trade's ID (duplicate), and only the rest form a new trade. Nothing is counted twice.
 */
function groupTradovateRows(rows: readonly TradovateRow[], existingIds: Iterable<string>): TradovateRow[][] {
  const storedByFill = new Map<string, Set<string>>();
  for (const id of existingIds) {
    if (!id.startsWith(TRADOVATE_ID_PREFIX)) continue;
    for (const fill of id.slice(TRADOVATE_ID_PREFIX.length).split("-")) {
      const ids = storedByFill.get(fill) ?? new Set<string>();
      storedByFill.set(fill, ids.add(id));
    }
  }

  // Union-find over row indexes.
  const parent = rows.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const owner = new Map<string, number>();
  const link = (key: string, i: number) => {
    const first = owner.get(key);
    if (first === undefined) owner.set(key, i);
    else parent[find(i)] = find(first);
  };

  rows.forEach((row, i) => {
    if (!row.buyFillId || !row.sellFillId) return;
    const sellIds = storedByFill.get(row.sellFillId);
    const storedId = [...(storedByFill.get(row.buyFillId) ?? [])].find((id) => sellIds?.has(id));
    if (storedId) {
      row.storedFills = storedId.slice(TRADOVATE_ID_PREFIX.length);
      link(`${row.sourceAccount}|stored|${storedId}`, i);
      return;
    }
    link(`${row.sourceAccount}|${row.symbol}|B|${row.buyFillId}`, i);
    link(`${row.sourceAccount}|${row.symbol}|S|${row.sellFillId}`, i);
  });

  const groups = new Map<number, TradovateRow[]>();
  rows.forEach((row, i) => {
    const root = find(i);
    const group = groups.get(root);
    if (group) group.push(row);
    else groups.set(root, [row]);
  });
  return [...groups.values()];
}

function parseTradovate(
  headers: readonly string[],
  rows: readonly Record<string, string>[],
  options: ParseAdapterOptions,
): { trades: NewTradeInput[]; skippedRows: number; missingFeeColumn: boolean; unknownFeeSymbols: string[] } {
  const lookup = buildHeaderLookup(headers);
  const occ = new Map<string, number>();
  const parsedRows: TradovateRow[] = [];
  const unknownFeeSymbols = new Set<string>();
  const missingFeeColumn = !["commission", "fees", "fee"].some((h) => lookup.has(h));
  const useFeeTable = missingFeeColumn && options.applyBulenoxFees === true;
  let skippedRows = 0;

  for (const row of rows) {
    const asset = pickCell(row, lookup, ["symbol", "Contract", "Product", "Instrument"]);
    const read = (names: readonly string[]) => readTime(pickCell(row, lookup, names), options.sourceTimeZone);
    const bought = read(["boughtTimestamp", "Buy Time", "Open Time"]);
    const sold = read(["soldTimestamp", "Sell Time", "Close Time"]);
    const rawPnl = parseBrokerNumber(pickCell(row, lookup, ["pnl", "Profit/Loss", "P&L", "Net PnL"]));

    let time = read(["Timestamp", "Date", "Time"]);
    let side: TradeSide | null = parseBrokerSide(pickCell(row, lookup, ["B/S", "Side", "Type"]));

    if (bought && sold) {
      const bMs = Date.parse(bought.iso);
      const sMs = Date.parse(sold.iso);
      time = sMs >= bMs ? sold : bought;
      if (!side) side = bMs <= sMs ? "Long" : "Short";
    } else if (!time) {
      time = sold ?? bought;
    }

    if (!asset || !time || rawPnl === null) {
      skippedRows += 1;
      continue;
    }

    const lotSize = parseBrokerNumber(pickCell(row, lookup, ["qty", "Filled Qty", "Quantity", "Size"])) ?? 1;
    let fee = Math.abs(parseBrokerNumber(pickCell(row, lookup, ["commission", "fees", "fee"])) ?? 0);
    if (useFeeTable) {
      const rate = bulenoxRoundTurnFee(asset);
      if (rate === null) unknownFeeSymbols.add(normalizeAssetSymbol(asset));
      else fee = rate * lotSize;
    }

    parsedRows.push({
      symbol: normalizeAssetSymbol(asset),
      buyFillId: pickCell(row, lookup, ["buyFillId"]).trim(),
      sellFillId: pickCell(row, lookup, ["sellFillId"]).trim(),
      time,
      side,
      lotSize,
      rawPnl,
      fee,
      riskAmount: resolveRisk(
        pickCell(row, lookup, ["Risk", "RiskAmount", "Risk ($)"]),
        options.fallbackRiskAmount,
      ),
      notes: pickCell(row, lookup, ["Notes", "Comment", "duration"]),
      explicitId: pickCell(row, lookup, ["Order ID", "Id", "Fill ID"]),
      sourceAccount: pickCell(row, lookup, ACCOUNT_COLUMNS).trim(),
    });
  }

  const trades = groupTradovateRows(parsedRows, options.existingExternalIds ?? []).map((group) => {
    // The last exit gives the trade its time, side, notes and risk.
    const last = group.reduce((a, b) => (Date.parse(b.time.iso) >= Date.parse(a.time.iso) ? b : a));
    const sum = (pick: (r: TradovateRow) => number) => group.reduce((total, r) => total + pick(r), 0);
    const rawPnl = round2(sum((r) => r.rawPnl));
    const fee = round2(sum((r) => r.fee));
    const lotSize = sum((r) => r.lotSize);
    const netPnl = fee > 0 ? computeNetPnlFromCosts(rawPnl, fee, 0) : rawPnl;

    const fillIds = group.flatMap((r) => (r.buyFillId && r.sellFillId ? [r.buyFillId, r.sellFillId] : []));
    const explicitId =
      last.storedFills ?? (fillIds.length > 0 ? [...new Set(fillIds)].sort().join("-") : last.explicitId);
    // Table fees stay out of the fingerprint, so the fee switch cannot create duplicates.
    const fingerprintPnl = useFeeTable ? rawPnl : netPnl;

    return finalizeTrade({
      accountId: options.accountId,
      sourceAccount: last.sourceAccount,
      asset: last.symbol,
      date: last.time.iso,
      side: last.side,
      lotSize,
      pnl: netPnl,
      grossPnl: fee > 0 ? rawPnl : null,
      fee,
      funding: 0,
      riskAmount: last.riskAmount,
      notes: last.notes,
      externalId: buildExternalId(
        "tradovate",
        explicitId,
        [last.time.key, last.symbol, last.side, lotSize, fingerprintPnl.toFixed(4)],
        occ,
        idScopeOf(options, last.sourceAccount),
      ),
    });
  });

  return { trades, skippedRows, missingFeeColumn, unknownFeeSymbols: [...unknownFeeSymbols] };
}

function parseRithmic(
  headers: readonly string[],
  rows: readonly Record<string, string>[],
  options: ParseAdapterOptions,
): { trades: NewTradeInput[]; skippedRows: number } {
  const lookup = buildHeaderLookup(headers);
  const occ = new Map<string, number>();
  const trades: NewTradeInput[] = [];
  let skippedRows = 0;

  for (const row of rows) {
    const asset = pickCell(row, lookup, ["Instrument", "Symbol", "Contract"]);
    const time = readTime(
      pickCell(row, lookup, ["Exit time", "Close Time", "Time", "Entry time", "Date"]),
      options.sourceTimeZone,
    );
    const dateIso = time?.iso;
    const grossRaw = parseBrokerNumber(pickCell(row, lookup, ["Gross Profit", "Gross P&L", "Gross PnL"]));
    const netOrProfit = parseBrokerNumber(
      pickCell(row, lookup, ["Net Profit", "Profit", "Realized P&L", "Closed P&L", "PnL"]),
    );

    if (!asset || !time || !dateIso || (grossRaw === null && netOrProfit === null)) {
      skippedRows += 1;
      continue;
    }

    const commission = Math.abs(parseBrokerNumber(pickCell(row, lookup, ["Commission", "Commissions"])) ?? 0);
    const extraFee = Math.abs(parseBrokerNumber(pickCell(row, lookup, ["Fee", "Fees"])) ?? 0);
    const totalFee = round2(commission + extraFee);

    let grossPnl: number | null;
    let netPnl: number;
    if (grossRaw !== null) {
      grossPnl = grossRaw;
      netPnl = netOrProfit !== null ? netOrProfit : computeNetPnlFromCosts(grossRaw, totalFee, 0);
    } else {
      // NinjaTrader/Rithmic "Profit" / "Realized P&L" with separate Commission column: keep Profit as Net PnL
      // and reconstruct Gross = Net + Fee so gross - fee = net stays consistent when fee > 0.
      netPnl = netOrProfit as number;
      grossPnl = totalFee > 0 ? round2(netPnl + totalFee) : null;
    }

    const side = parseBrokerSide(pickCell(row, lookup, ["Market pos.", "Side", "Buy/Sell", "Type"]));
    const lotSize = parseBrokerNumber(pickCell(row, lookup, ["Qty", "Quantity", "Size", "Contracts"])) ?? 1;
    // "Trade number" is not an ID: NinjaTrader restarts it at 1 in every report.
    const rawId = pickCell(row, lookup, ["Order Number", "Trade ID", "Order ID", "Id"]);
    const riskAmount = resolveRisk(
      pickCell(row, lookup, ["Risk", "RiskAmount", "Risk ($)"]),
      options.fallbackRiskAmount,
    );
    const notes = pickCell(row, lookup, ["Strategy", "Notes", "Comment", "Exit name"]);
    const externalId = buildExternalId(
      "rithmic",
      rawId,
      [time.key, normalizeAssetSymbol(asset), side, lotSize, netPnl.toFixed(4), totalFee.toFixed(4)],
      occ,
      idScopeOf(options, pickCell(row, lookup, ACCOUNT_COLUMNS)),
    );

    trades.push(
      finalizeTrade({
        accountId: options.accountId,
        sourceAccount: pickCell(row, lookup, ACCOUNT_COLUMNS),
        asset,
        date: dateIso,
        side,
        lotSize,
        pnl: netPnl,
        grossPnl,
        fee: totalFee,
        funding: 0,
        riskAmount,
        notes,
        externalId,
      }),
    );
  }

  return { trades, skippedRows };
}

const MT5_NON_TRADE_TYPES = new Set(["balance", "credit", "deposit", "withdrawal", "charge", "correction", "bonus"]);

function parseMt5(
  headers: readonly string[],
  rows: readonly Record<string, string>[],
  options: ParseAdapterOptions,
): { trades: NewTradeInput[]; skippedRows: number } {
  const lookup = buildHeaderLookup(headers);
  const occ = new Map<string, number>();
  const trades: NewTradeInput[] = [];
  let skippedRows = 0;

  for (const row of rows) {
    const rawType = pickCell(row, lookup, ["Type", "Direction", "Action"]).trim().toLowerCase();
    if (MT5_NON_TRADE_TYPES.has(rawType)) {
      skippedRows += 1;
      continue;
    }

    const asset = pickCell(row, lookup, ["Symbol", "Item", "Asset"]);
    // MT5 Position history often has duplicate "Time" headers: first = open time, second ("Time.1") = close time.
    const time = readTime(
      pickCell(row, lookup, ["Close Time", "Time.1", "Time", "Open Time", "Date"]),
      options.sourceTimeZone,
    );
    const dateIso = time?.iso;
    const grossProfit = parseBrokerNumber(pickCell(row, lookup, ["Profit", "Gross Profit", "PnL"]));

    if (!asset || !time || !dateIso || grossProfit === null) {
      skippedRows += 1;
      continue;
    }

    const commission = Math.abs(parseBrokerNumber(pickCell(row, lookup, ["Commission", "Fee"])) ?? 0);
    const taxes = Math.abs(parseBrokerNumber(pickCell(row, lookup, ["Taxes", "Tax"])) ?? 0);
    const totalFee = round2(commission + taxes);
    const swap = parseBrokerNumber(pickCell(row, lookup, ["Swap", "Funding"])) ?? 0;
    const netPnl = computeNetPnlFromCosts(grossProfit, totalFee, swap);

    const side = parseBrokerSide(rawType);
    const lotSize = parseBrokerNumber(pickCell(row, lookup, ["Volume", "Lots", "Size", "Qty"])) ?? 1;
    const rawId = pickCell(row, lookup, ["Position", "Ticket", "Deal", "Order", "Id"]);
    const riskAmount = resolveRisk(
      pickCell(row, lookup, ["Risk", "RiskAmount", "Risk ($)"]),
      options.fallbackRiskAmount,
    );
    const notes = pickCell(row, lookup, ["Comment", "Notes"]);
    const externalId = buildExternalId(
      "mt5",
      rawId,
      [time.key, normalizeAssetSymbol(asset), side, lotSize, netPnl.toFixed(4), totalFee.toFixed(4), swap.toFixed(4)],
      occ,
      idScopeOf(options, pickCell(row, lookup, ACCOUNT_COLUMNS)),
    );

    trades.push(
      finalizeTrade({
        accountId: options.accountId,
        sourceAccount: pickCell(row, lookup, ACCOUNT_COLUMNS),
        asset,
        date: dateIso,
        side,
        lotSize,
        pnl: netPnl,
        grossPnl: grossProfit,
        fee: totalFee,
        funding: swap,
        riskAmount,
        notes,
        externalId,
      }),
    );
  }

  return { trades, skippedRows };
}

function formatBetterVestNotes(exitReasonRaw: string, tagsRaw: string, noteRaw: string): string {
  const exitReason = exitReasonRaw.trim();
  const note = noteRaw.trim();
  const cleanedTags = tagsRaw
    .trim()
    .replace(/^\[+|\]+$/g, "")
    .split(/[,;|]/)
    .map((tag) => tag.trim())
    .filter(Boolean);

  const base = exitReason && note ? `${exitReason} — ${note}` : exitReason || note;
  if (cleanedTags.length > 0) {
    const tagSuffix = `[${cleanedTags.join(", ")}]`;
    return base ? `${base} ${tagSuffix}` : tagSuffix;
  }
  return base;
}

const COMPETING_PROP_FIRMS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "Topstep", pattern: /\btopstep(?:x)?\b/i },
  { label: "Bulenox", pattern: /\bbulenox\b/i },
  { label: "Apex", pattern: /\bapex\b/i },
  { label: "FTMO", pattern: /\bftmo\b/i },
  { label: "MyFundedFutures", pattern: /\b(?:my\s*funded\s*futures|mffu?)\b/i },
  { label: "Tradeify", pattern: /\btradeify\b/i },
  { label: "FundedNext", pattern: /\bfunded\s*next\b/i },
  { label: "TakeProfitTrader", pattern: /\btake\s*profit\s*trader\b/i },
  { label: "Alpha Futures", pattern: /\balpha\s*futures\b/i },
  { label: "The5ers", pattern: /\bthe5ers\b/i },
  { label: "FundingPips", pattern: /\bfunding\s*pips\b/i },
];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseAccountSizeGuess(text: string): number | undefined {
  const kMatch = /\b(\d+(?:\.\d+)?)\s*[kK]\b/.exec(text);
  if (kMatch) {
    const num = Number(kMatch[1]);
    if (Number.isFinite(num) && num > 0) {
      return Math.round(num * 1000);
    }
  }
  const dollarMatch = /\$\s*(\d{1,3}(?:,\d{3})+|\d{4,6})\b/.exec(text);
  if (dollarMatch) {
    const num = Number(dollarMatch[1].replace(/,/g, ""));
    if (Number.isFinite(num) && num > 0) {
      return num;
    }
  }
  return undefined;
}

function extractBetterVestAccountHint(
  lookup: Map<string, string>,
  rows: readonly Record<string, string>[],
): CsvAccountHint | undefined {
  let accountName: string | undefined;
  let accountPlan: string | undefined;

  for (const row of rows) {
    if (!accountName) {
      const rawName = pickCell(row, lookup, ["account", "account_name", "accountName"]).trim();
      if (rawName) accountName = rawName;
    }
    if (!accountPlan) {
      const rawPlan = pickCell(row, lookup, ["account_plan", "accountPlan", "plan"]).trim();
      if (rawPlan) accountPlan = rawPlan;
    }
    if (accountName && accountPlan) break;
  }

  if (!accountName && !accountPlan) return undefined;

  const initialBalanceGuess =
    (accountPlan ? parseAccountSizeGuess(accountPlan) : undefined) ??
    (accountName ? parseAccountSizeGuess(accountName) : undefined);

  const combined = `${accountPlan ?? ""} ${accountName ?? ""}`.trim();
  const matchedCompeting = COMPETING_PROP_FIRMS.find((f) => f.pattern.test(combined));
  const firmHint = /\bvest\b/i.test(combined)
    ? "Vest"
    : matchedCompeting
      ? matchedCompeting.label
      : "Vest";

  return {
    ...(accountName ? { accountName } : {}),
    ...(accountPlan ? { accountPlan } : {}),
    ...(initialBalanceGuess !== undefined ? { initialBalanceGuess } : {}),
    firmHint,
  };
}

/**
 * Pure non-blocking guard checking whether a CSV's extracted account hint clashes with the
 * active destination account (either by balance size or by competing prop firm name).
 * Returns `null` when compatible or uncertain (never false-positives on generic account names).
 */
export function detectImportAccountMismatch(
  hint: CsvAccountHint | null | undefined,
  activeAccount: ImportAccountMismatchTarget | null | undefined,
): ImportAccountMismatch | null {
  if (!hint || !activeAccount) return null;

  const reasons: Array<"balance" | "firm"> = [];

  if (
    hint.initialBalanceGuess != null &&
    Number.isFinite(hint.initialBalanceGuess) &&
    hint.initialBalanceGuess > 0 &&
    Number.isFinite(activeAccount.initialBalance) &&
    activeAccount.initialBalance > 0 &&
    Math.abs(hint.initialBalanceGuess - activeAccount.initialBalance) >= 1
  ) {
    reasons.push("balance");
  }

  let accountFirm: string | undefined;
  const hintFirm = hint.firmHint?.trim();
  if (hintFirm) {
    const targetText = `${activeAccount.name ?? ""} ${activeAccount.type ?? ""}`.trim();
    const mentionsHintFirm = new RegExp(`\\b${escapeRegExp(hintFirm)}\\b`, "i").test(targetText);
    if (!mentionsHintFirm) {
      const competing = COMPETING_PROP_FIRMS.find(
        (f) => f.label.toLowerCase() !== hintFirm.toLowerCase() && f.pattern.test(targetText),
      );
      if (competing) {
        reasons.push("firm");
        accountFirm = competing.label;
      }
    }
  }

  if (reasons.length === 0) return null;

  return {
    reasons,
    ...(hint.initialBalanceGuess !== undefined ? { detectedBalance: hint.initialBalanceGuess } : {}),
    accountBalance: activeAccount.initialBalance,
    ...(hintFirm ? { detectedFirm: hintFirm } : {}),
    ...(accountFirm ? { accountFirm } : {}),
    ...(hint.accountPlan ? { accountPlan: hint.accountPlan } : {}),
    ...(hint.accountName ? { accountName: hint.accountName } : {}),
  };
}

function parseBetterVest(
  headers: readonly string[],
  rows: readonly Record<string, string>[],
  options: ParseAdapterOptions,
): { trades: NewTradeInput[]; skippedRows: number; accountHint?: CsvAccountHint } {
  const lookup = buildHeaderLookup(headers);
  const occ = new Map<string, number>();
  const trades: NewTradeInput[] = [];
  let skippedRows = 0;
  const accountHint = extractBetterVestAccountHint(lookup, rows);

  for (const row of rows) {
    // Owner choice: prefer human-friendly `display` (e.g. NAS100-PERP), falling back to raw `symbol`.
    const asset = pickCell(row, lookup, ["display", "symbol"]);
    const closeUtcRaw = pickCell(row, lookup, ["close_time_utc", "closeTimeUtc"]);
    const closeEtRaw = pickCell(row, lookup, ["close_time_et", "closeTimeEt"]);
    const dateIso =
      parseBrokerDate(closeUtcRaw) ??
      parseDateInTimeZone(closeEtRaw, "America/New_York");

    const grossRaw = parseBrokerNumber(pickCell(row, lookup, ["gross", "gross_pnl", "Gross PnL"]));
    const netRaw = parseBrokerNumber(pickCell(row, lookup, ["net", "net_pnl", "Net PnL"]));

    if (!asset || !dateIso || (grossRaw === null && netRaw === null)) {
      skippedRows += 1;
      continue;
    }

    const fee = Math.abs(parseBrokerNumber(pickCell(row, lookup, ["fee", "fees", "commission"])) ?? 0);
    const funding = parseBrokerNumber(pickCell(row, lookup, ["funding", "funding_fee", "swap"])) ?? 0;

    let grossPnl: number | null;
    let netPnl: number;
    if (grossRaw !== null && netRaw !== null) {
      grossPnl = grossRaw;
      netPnl = netRaw;
    } else if (grossRaw !== null) {
      grossPnl = grossRaw;
      netPnl = computeNetPnlFromCosts(grossRaw, fee, funding);
    } else {
      netPnl = netRaw as number;
      grossPnl = fee > 0 || funding !== 0 ? round6(netPnl + fee - funding) : null;
    }

    const side = parseBrokerSide(pickCell(row, lookup, ["side", "direction"]));
    const lotSize = Math.abs(parseBrokerNumber(pickCell(row, lookup, ["qty", "size", "quantity"])) ?? 1);
    const riskAmount = resolveRisk(
      pickCell(row, lookup, ["risk_usd", "riskUsd", "risk", "Risk ($)"]),
      options.fallbackRiskAmount,
      6,
    );
    const notes = formatBetterVestNotes(
      pickCell(row, lookup, ["exit_reason", "exitReason"]),
      pickCell(row, lookup, ["tags"]),
      pickCell(row, lookup, ["note", "notes"]),
    );
    const tradeId = pickCell(row, lookup, ["trade_id", "tradeId", "id"]);
    const externalId = buildExternalId(
      "better_vest",
      tradeId,
      [
        dateIso,
        normalizeAssetSymbol(asset),
        side,
        lotSize,
        round6(netPnl).toFixed(6),
        round6(fee).toFixed(6),
        round6(funding).toFixed(6),
      ],
      occ,
      idScopeOf(options, pickCell(row, lookup, ACCOUNT_COLUMNS)),
    );

    trades.push(
      finalizeTrade({
        accountId: options.accountId,
        sourceAccount: pickCell(row, lookup, ACCOUNT_COLUMNS),
        asset,
        date: dateIso,
        side,
        lotSize,
        pnl: netPnl,
        grossPnl,
        fee,
        funding,
        riskAmount,
        notes,
        externalId,
        precision: 6,
      }),
    );
  }

  return { trades, skippedRows, ...(accountHint ? { accountHint } : {}) };
}

interface VestFill {
  index: number;
  fillId: string;
  symbol: string;
  side: TradeSide | null;
  qty: number;
  price: number;
  fee: number;
  funding: number;
  realizedPnl: number | null;
  riskAmount: number | null;
  notes: string;
  dateIso: string;
  timestampMs: number;
  sourceAccount: string;
}

interface OpenFifoLot {
  side: TradeSide;
  remainingQty: number;
  entryPrice: number;
  remainingFee: number;
  remainingFunding: number;
  fillId: string;
  riskAmount: number | null;
}

const EPS = 1e-10;

function parseVestFills(
  headers: readonly string[],
  rows: readonly Record<string, string>[],
  options: ParseAdapterOptions,
): { trades: NewTradeInput[]; skippedRows: number; openFillsCount: number; openFillsSymbols: string[] } {
  const lookup = buildHeaderLookup(headers);
  const fills: VestFill[] = [];
  let skippedRows = 0;

  const rowsPerAccount = new Map<string, number>();

  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    const sourceAccount = pickCell(row, lookup, ACCOUNT_COLUMNS).trim();
    const accountRow = rowsPerAccount.get(sourceAccount) ?? 0;
    rowsPerAccount.set(sourceAccount, accountRow + 1);
    const rawSymbol = pickCell(row, lookup, ["symbol", "market", "asset", "pair", "instrument"]);
    const dateIso = parseBrokerDate(
      pickCell(row, lookup, ["time", "timestamp", "createdAt", "executedAt", "date"]),
    );
    const qty = Math.abs(parseBrokerNumber(pickCell(row, lookup, ["qty", "size", "quantity", "amount"])) ?? 0);
    const price = parseBrokerNumber(pickCell(row, lookup, ["price", "fillPrice", "execPrice", "avgPrice"])) ?? 0;
    const fee = Math.abs(parseBrokerNumber(pickCell(row, lookup, ["fee", "commission", "fees"])) ?? 0);
    const funding = parseBrokerNumber(pickCell(row, lookup, ["funding", "fundingFee", "fundingPayment", "swap"])) ?? 0;
    const realizedPnl = parseBrokerNumber(pickCell(row, lookup, ["realizedPnl", "realized_pnl", "pnl"]));
    const side = parseBrokerSide(pickCell(row, lookup, ["side", "direction", "type"]));

    // Allow standalone funding rows (qty === 0 && funding !== 0) if symbol & date exist.
    const isFundingOnly = qty <= EPS && Math.abs(funding) > EPS && !!rawSymbol && !!dateIso;
    if (!rawSymbol || !dateIso || (!isFundingOnly && (qty <= EPS || !side))) {
      skippedRows += 1;
      continue;
    }

    const symbol = normalizeAssetSymbol(rawSymbol);
    const explicitFillId = pickCell(row, lookup, ["fillId", "fill_id", "tradeId", "trade_id", "id", "orderId"]);
    const fillId =
      explicitFillId.trim() ||
      fnv1aHex(`${symbol}|${side ?? "FUND"}|${qty}|${price}|${dateIso}|${sourceAccount ? accountRow : idx}`);

    const riskAmount = resolveRisk(
      pickCell(row, lookup, ["Risk", "RiskAmount", "Risk ($)"]),
      options.fallbackRiskAmount,
    );
    const notes = pickCell(row, lookup, ["notes", "comment"]);

    fills.push({
      index: idx,
      fillId,
      symbol,
      side,
      qty,
      price,
      fee,
      funding,
      realizedPnl,
      riskAmount,
      notes,
      dateIso,
      timestampMs: Date.parse(dateIso),
      sourceAccount,
    });
  }

  // Chronological FIFO order
  fills.sort((a, b) => a.timestampMs - b.timestampMs || a.index - b.index);

  const openQueues = new Map<string, OpenFifoLot[]>();
  const trades: NewTradeInput[] = [];

  for (const fill of fills) {
    // One FIFO per account and symbol: a fill never closes another account's position.
    const queueKey = `${fill.sourceAccount}\u0000${fill.symbol}`;
    let queue = openQueues.get(queueKey);
    if (!queue) {
      queue = [];
      openQueues.set(queueKey, queue);
    }

    // Standalone funding payment attaches to the front open lot of that symbol.
    if (fill.qty <= EPS) {
      if (queue.length > 0) {
        queue[0].remainingFunding += fill.funding;
      }
      continue;
    }

    const fillSide = fill.side as TradeSide;

    // Opening / adding in the same direction
    if (queue.length === 0 || queue[0].side === fillSide) {
      queue.push({
        side: fillSide,
        remainingQty: fill.qty,
        entryPrice: fill.price,
        remainingFee: fill.fee,
        remainingFunding: fill.funding,
        fillId: fill.fillId,
        riskAmount: fill.riskAmount,
      });
      continue;
    }

    // Closing (or reducing / flipping) opposite-direction open lots FIFO
    const closedSide = queue[0].side;
    let qtyLeftToMatch = fill.qty;
    let totalMatchedQty = 0;
    let totalGrossPnl = 0;
    let totalFee = 0;
    let totalFunding = 0;
    const contributingIds: string[] = [];
    let matchedRisk: number | null = fill.riskAmount;

    while (qtyLeftToMatch > EPS && queue.length > 0) {
      const lot = queue[0];
      const matchedQty = Math.min(lot.remainingQty, qtyLeftToMatch);
      const openRatio = matchedQty / lot.remainingQty;
      const closeRatio = matchedQty / fill.qty;

      const openFeePart = lot.remainingFee * openRatio;
      const openFundingPart = lot.remainingFunding * openRatio;
      const closeFeePart = fill.fee * closeRatio;
      const closeFundingPart = fill.funding * closeRatio;

      let sliceGross: number;
      if (lot.entryPrice > 0 && fill.price > 0) {
        const diff = closedSide === "Long" ? fill.price - lot.entryPrice : lot.entryPrice - fill.price;
        sliceGross = diff * matchedQty;
      } else if (fill.realizedPnl !== null) {
        sliceGross = fill.realizedPnl * closeRatio;
      } else {
        sliceGross = 0;
      }

      totalMatchedQty += matchedQty;
      totalGrossPnl += sliceGross;
      totalFee += openFeePart + closeFeePart;
      totalFunding += openFundingPart + closeFundingPart;
      contributingIds.push(lot.fillId);
      if (matchedRisk === null && lot.riskAmount !== null) {
        matchedRisk = lot.riskAmount;
      }

      lot.remainingQty -= matchedQty;
      lot.remainingFee -= openFeePart;
      lot.remainingFunding -= openFundingPart;
      if (lot.remainingQty <= EPS) {
        queue.shift();
      }
      qtyLeftToMatch -= matchedQty;
    }

    if (totalMatchedQty > EPS) {
      contributingIds.push(fill.fillId);
      const grossRounded = round2(totalGrossPnl);
      const feeRounded = round2(totalFee);
      const fundingRounded = round2(totalFunding);
      const netRounded = computeNetPnlFromCosts(grossRounded, feeRounded, fundingRounded);
      const externalId = `vest:${fnv1aHex(
        `${fill.symbol}|${closedSide}|${contributingIds.join("+")}|${roundQty(totalMatchedQty)}|${fill.dateIso}`,
      )}`;

      trades.push(
        finalizeTrade({
          accountId: options.accountId,
          sourceAccount: fill.sourceAccount,
          asset: fill.symbol,
          date: fill.dateIso,
          side: closedSide,
          lotSize: totalMatchedQty,
          pnl: netRounded,
          grossPnl: grossRounded,
          fee: feeRounded,
          funding: fundingRounded,
          riskAmount: matchedRisk,
          notes: fill.notes,
          externalId,
        }),
      );
    }

    // Position flip: excess closing qty opens a new opposite lot
    if (qtyLeftToMatch > EPS) {
      const flipRatio = qtyLeftToMatch / fill.qty;
      queue.push({
        side: fillSide,
        remainingQty: qtyLeftToMatch,
        entryPrice: fill.price,
        remainingFee: fill.fee * flipRatio,
        remainingFunding: fill.funding * flipRatio,
        fillId: fill.fillId,
        riskAmount: fill.riskAmount,
      });
    }
  }

  let openFillsCount = 0;
  const openFillsSymbols: string[] = [];
  for (const [queueKey, queue] of openQueues.entries()) {
    const symbol = queueKey.split("\u0000")[1];
    const activeLots = queue.filter((lot) => lot.remainingQty > EPS);
    if (activeLots.length > 0) {
      openFillsCount += activeLots.length;
      if (!openFillsSymbols.includes(symbol)) openFillsSymbols.push(symbol);
    }
  }

  return { trades, skippedRows, openFillsCount, openFillsSymbols };
}

function parseGeneric(
  headers: readonly string[],
  rows: readonly Record<string, string>[],
  options: ParseAdapterOptions,
): { trades: NewTradeInput[]; skippedRows: number } {
  const lookup = buildHeaderLookup(headers);
  const inferred = inferGenericMapping(headers);
  const mapping: Partial<GenericColumnMapping> = {
    ...inferred,
    ...options.columnMapping,
  };
  const occ = new Map<string, number>();
  const trades: NewTradeInput[] = [];
  let skippedRows = 0;

  const readCol = (row: Record<string, string>, col: string | undefined): string => {
    if (!col) return "";
    return row[col] ?? "";
  };

  // A column that says UTC/GMT is already zoned: never shift it.
  const timeZone = /utc|gmt/i.test(mapping.date ?? "") ? undefined : options.sourceTimeZone;

  for (const row of rows) {
    const asset = readCol(row, mapping.asset);
    const time = readTime(readCol(row, mapping.date), timeZone);
    const dateIso = time?.iso;
    const netVal = parseBrokerNumber(readCol(row, mapping.netPnl));
    const grossVal = parseBrokerNumber(readCol(row, mapping.grossPnl));

    if (!asset || !time || !dateIso || (netVal === null && grossVal === null)) {
      skippedRows += 1;
      continue;
    }

    const fee = Math.abs(parseBrokerNumber(readCol(row, mapping.fee)) ?? 0);
    const funding = parseBrokerNumber(readCol(row, mapping.funding)) ?? 0;

    let grossPnl: number | null;
    let netPnl: number;
    if (grossVal !== null && netVal !== null) {
      grossPnl = grossVal;
      netPnl = netVal;
    } else if (grossVal !== null) {
      grossPnl = grossVal;
      netPnl = computeNetPnlFromCosts(grossVal, fee, funding);
    } else {
      netPnl = netVal as number;
      grossPnl = null;
    }

    const side = parseBrokerSide(readCol(row, mapping.side));
    const lotSize = parseBrokerNumber(readCol(row, mapping.lotSize)) ?? 1;
    const riskAmount = resolveRisk(readCol(row, mapping.riskAmount), options.fallbackRiskAmount);
    const notes = readCol(row, mapping.notes);
    const rawId = readCol(row, mapping.externalId);
    const externalId = buildExternalId(
      "csv",
      rawId,
      [
        time.key,
        normalizeAssetSymbol(asset),
        side,
        lotSize,
        netPnl.toFixed(4),
        fee.toFixed(4),
        funding.toFixed(4),
      ],
      occ,
      idScopeOf(options, pickCell(row, lookup, ACCOUNT_COLUMNS)),
    );

    trades.push(
      finalizeTrade({
        accountId: options.accountId,
        sourceAccount: pickCell(row, lookup, ACCOUNT_COLUMNS),
        asset,
        date: dateIso,
        side,
        lotSize,
        pnl: netPnl,
        grossPnl,
        fee,
        funding,
        riskAmount,
        notes,
        externalId,
      }),
    );
  }

  return { trades, skippedRows };
}

export function summarizeTotals(trades: readonly NewTradeInput[], precision: 2 | 6 = 2) {
  const roundMoney = precision === 6 ? round6 : round2;
  let grossPnl = 0;
  let fee = 0;
  let funding = 0;
  let netPnl = 0;

  for (const t of trades) {
    const tFee = t.fee ?? 0;
    const tFunding = t.funding ?? 0;
    const tGross = t.grossPnl ?? roundMoney(t.pnl + tFee - tFunding);
    grossPnl += tGross;
    fee += tFee;
    funding += tFunding;
    netPnl += t.pnl;
  }

  return {
    grossPnl: roundMoney(grossPnl),
    fee: roundMoney(fee),
    funding: roundMoney(funding),
    netPnl: roundMoney(netPnl),
  };
}

export function parseCsvImport(
  rawText: string,
  options: ParseAdapterOptions & { adapter?: CsvAdapterId | "auto" },
): ParsedCsvImport {
  const parsed = parseCsv(rawText);
  const detectedAdapter = detectCsvAdapter(parsed.headers);
  const adapter: CsvAdapterId =
    !options.adapter || options.adapter === "auto" ? detectedAdapter : options.adapter;

  let trades: ImportedTrade[] = [];
  let skippedRows = 0;
  let openFillsCount = 0;
  let openFillsSymbols: string[] = [];
  let accountHint: CsvAccountHint | undefined;
  let missingFeeColumn = false;
  let unknownFeeSymbols: string[] = [];
  zonelessInstants.clear();

  switch (adapter) {
    case "topstepx": {
      const res = parseTopstepX(parsed.headers, parsed.rows, options);
      trades = res.trades;
      skippedRows = res.skippedRows;
      break;
    }
    case "tradovate": {
      const res = parseTradovate(parsed.headers, parsed.rows, options);
      trades = res.trades;
      skippedRows = res.skippedRows;
      missingFeeColumn = res.missingFeeColumn;
      unknownFeeSymbols = res.unknownFeeSymbols;
      break;
    }
    case "rithmic": {
      const res = parseRithmic(parsed.headers, parsed.rows, options);
      trades = res.trades;
      skippedRows = res.skippedRows;
      break;
    }
    case "mt5": {
      const res = parseMt5(parsed.headers, parsed.rows, options);
      trades = res.trades;
      skippedRows = res.skippedRows;
      break;
    }
    case "better_vest": {
      const res = parseBetterVest(parsed.headers, parsed.rows, options);
      trades = res.trades;
      skippedRows = res.skippedRows;
      accountHint = res.accountHint;
      break;
    }
    case "vest_fills": {
      const res = parseVestFills(parsed.headers, parsed.rows, options);
      trades = res.trades;
      skippedRows = res.skippedRows;
      openFillsCount = res.openFillsCount;
      openFillsSymbols = res.openFillsSymbols;
      break;
    }
    case "generic": {
      const res = parseGeneric(parsed.headers, parsed.rows, options);
      trades = res.trades;
      skippedRows = res.skippedRows;
      break;
    }
  }

  const zonelessSample = trades.find((t) => zonelessInstants.has(t.date as string))?.date;

  return {
    adapter,
    detectedAdapter,
    headers: parsed.headers,
    delimiter: parsed.delimiter,
    trades,
    skippedRows,
    openFillsCount,
    openFillsSymbols,
    totals: summarizeTotals(trades, adapter === "better_vest" ? 6 : 2),
    ...(accountHint ? { accountHint } : {}),
    ...(zonelessSample ? { zonelessSample } : {}),
    ...(missingFeeColumn ? { missingFeeColumn, unknownFeeSymbols } : {}),
  };
}
