import type { Account } from "@/store/useAccountStore";

export type CalculatorMode = "perps" | "futures" | "forex";
export type PerpsMarketCategory = "crypto" | "index_fx" | "metals";

export interface FuturesPreset {
  id: string;
  symbol: string;
  dollarPerPoint: number;
}

export interface ForexPreset {
  id: string;
  symbol: string;
  pipValuePerLot: number;
}

export const FUTURES_PRESETS: readonly FuturesPreset[] = [
  { id: "MNQ", symbol: "MNQ", dollarPerPoint: 2 },
  { id: "NQ", symbol: "NQ", dollarPerPoint: 20 },
  { id: "MES", symbol: "MES", dollarPerPoint: 5 },
  { id: "ES", symbol: "ES", dollarPerPoint: 50 },
  { id: "MGC", symbol: "MGC", dollarPerPoint: 10 },
  { id: "GC", symbol: "GC", dollarPerPoint: 100 },
  { id: "MCL", symbol: "MCL", dollarPerPoint: 100 },
  { id: "CL", symbol: "CL", dollarPerPoint: 1000 },
] as const;

export const FOREX_PRESETS: readonly ForexPreset[] = [
  { id: "EURUSD", symbol: "EURUSD", pipValuePerLot: 10 },
  { id: "XAUUSD", symbol: "XAUUSD", pipValuePerLot: 10 },
  { id: "USDJPY", symbol: "USDJPY", pipValuePerLot: 6.7 },
  { id: "US100", symbol: "US100", pipValuePerLot: 1 },
] as const;

export const WEEKEND_LEVERAGE_CAPS: Record<PerpsMarketCategory, number | null> = {
  crypto: null,
  index_fx: 5,
  metals: 3,
};

function roundTo(n: number, decimals: number): number {
  const factor = 10 ** decimals;
  const r = Math.round(n * factor) / factor;
  return Object.is(r, -0) ? 0 : r;
}

function isPositiveFinite(v: number): boolean {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

function isBufferDanger(risks: readonly number[], bufferRemaining: number | null | undefined): boolean {
  if (bufferRemaining === null || bufferRemaining === undefined || !Number.isFinite(bufferRemaining)) {
    return false;
  }
  return risks.some((r) => Number.isFinite(r) && r > bufferRemaining);
}

/* ------------------------------------------------------------------------------------------------
 * 1. Perps (Vest / Crypto / Index / Metals -PERP)
 * ---------------------------------------------------------------------------------------------- */

export interface PerpsPositionInput {
  riskDollar: number;
  entryPrice: number;
  stopLossPrice: number;
  leverage: number;
  marketCategory: PerpsMarketCategory;
  bufferRemaining?: number | null;
}

export interface PerpsPositionResult {
  valid: boolean;
  side: "Long" | "Short" | null;
  stopDistancePrice: number;
  stopDistancePct: number;
  qty: number;
  notionalUsd: number;
  marginRequiredUsd: number;
  weekendLeverageCap: number | null;
  weekendLeverageWarning: boolean;
  bufferDangerWarning: boolean;
}

export function calculatePerpsPosition(input: PerpsPositionInput): PerpsPositionResult {
  const { riskDollar, entryPrice, stopLossPrice, leverage, marketCategory, bufferRemaining } = input;
  const weekendLeverageCap = WEEKEND_LEVERAGE_CAPS[marketCategory];
  const weekendLeverageWarning =
    weekendLeverageCap !== null && Number.isFinite(leverage) && leverage > weekendLeverageCap;
  const bufferDangerWarning = isBufferDanger([riskDollar], bufferRemaining);

  if (
    !isPositiveFinite(riskDollar) ||
    !isPositiveFinite(entryPrice) ||
    !isPositiveFinite(stopLossPrice) ||
    !isPositiveFinite(leverage) ||
    entryPrice === stopLossPrice
  ) {
    return {
      valid: false,
      side: null,
      stopDistancePrice: 0,
      stopDistancePct: 0,
      qty: 0,
      notionalUsd: 0,
      marginRequiredUsd: 0,
      weekendLeverageCap,
      weekendLeverageWarning,
      bufferDangerWarning,
    };
  }

  const side = entryPrice > stopLossPrice ? "Long" : "Short";
  const stopDistancePrice = Math.abs(entryPrice - stopLossPrice);
  const stopDistancePct = roundTo((stopDistancePrice / entryPrice) * 100, 4);
  const qty = roundTo(riskDollar / stopDistancePrice, 6);
  const notionalUsd = roundTo((riskDollar / stopDistancePrice) * entryPrice, 2);
  const marginRequiredUsd = roundTo(notionalUsd / leverage, 2);

  return {
    valid: true,
    side,
    stopDistancePrice: roundTo(stopDistancePrice, 6),
    stopDistancePct,
    qty,
    notionalUsd,
    marginRequiredUsd,
    weekendLeverageCap,
    weekendLeverageWarning,
    bufferDangerWarning,
  };
}

/* ------------------------------------------------------------------------------------------------
 * 2. Futures (CME — Topstep / Bulenox / Apex)
 * ---------------------------------------------------------------------------------------------- */

export interface FuturesPositionInput {
  riskDollar: number;
  stopPoints: number;
  dollarPerPoint: number;
  maxPositions?: number | null;
  bufferRemaining?: number | null;
}

export interface FuturesPositionResult {
  valid: boolean;
  contracts: number;
  riskPerContract: number;
  actualRiskDollar: number;
  tooSmallWarning: boolean;
  maxPositionsExceededWarning: boolean;
  bufferDangerWarning: boolean;
}

export function calculateFuturesPosition(input: FuturesPositionInput): FuturesPositionResult {
  const { riskDollar, stopPoints, dollarPerPoint, maxPositions, bufferRemaining } = input;
  const bufferDangerWarning = isBufferDanger([riskDollar], bufferRemaining);

  if (!isPositiveFinite(riskDollar) || !isPositiveFinite(stopPoints) || !isPositiveFinite(dollarPerPoint)) {
    return {
      valid: false,
      contracts: 0,
      riskPerContract: 0,
      actualRiskDollar: 0,
      tooSmallWarning: false,
      maxPositionsExceededWarning: false,
      bufferDangerWarning,
    };
  }

  const riskPerContract = roundTo(stopPoints * dollarPerPoint, 2);
  // Safe exact floor (tolerates 1e-9 IEEE-754 representation drift like 5.0 -> 4.999999999999999)
  const rawContracts = riskDollar / (stopPoints * dollarPerPoint);
  const contracts = Math.floor(Math.round(rawContracts * 1e9) / 1e9);
  const actualRiskDollar = roundTo(contracts * stopPoints * dollarPerPoint, 2);
  const tooSmallWarning = contracts < 1;
  const maxPositionsExceededWarning =
    maxPositions != null && Number.isFinite(maxPositions) && maxPositions > 0 && contracts > maxPositions;

  return {
    valid: true,
    contracts,
    riskPerContract,
    actualRiskDollar,
    tooSmallWarning,
    maxPositionsExceededWarning,
    bufferDangerWarning: isBufferDanger([riskDollar, actualRiskDollar], bufferRemaining),
  };
}

/* ------------------------------------------------------------------------------------------------
 * 3. Forex / CFD (FTMO / FundedNext / FundingPips)
 * ---------------------------------------------------------------------------------------------- */

export interface ForexPositionInput {
  riskDollar: number;
  stopPips: number;
  pipValuePerLot: number;
  bufferRemaining?: number | null;
}

export interface ForexPositionResult {
  valid: boolean;
  lots: number;
  riskPerLot: number;
  actualRiskDollar: number;
  tooSmallWarning: boolean;
  bufferDangerWarning: boolean;
}

export function calculateForexPosition(input: ForexPositionInput): ForexPositionResult {
  const { riskDollar, stopPips, pipValuePerLot, bufferRemaining } = input;
  const bufferDangerWarning = isBufferDanger([riskDollar], bufferRemaining);

  if (!isPositiveFinite(riskDollar) || !isPositiveFinite(stopPips) || !isPositiveFinite(pipValuePerLot)) {
    return {
      valid: false,
      lots: 0,
      riskPerLot: 0,
      actualRiskDollar: 0,
      tooSmallWarning: false,
      bufferDangerWarning,
    };
  }

  const riskPerLot = roundTo(stopPips * pipValuePerLot, 2);
  const rawLots = riskDollar / (stopPips * pipValuePerLot);
  // Floor strictly to 0.01 lot increments (tolerating 1e-9 IEEE-754 drift for exact hundredths)
  const lots = Math.floor(Math.round(rawLots * 1e9) / 1e7) / 100;
  const actualRiskDollar = roundTo(lots * stopPips * pipValuePerLot, 2);
  const tooSmallWarning = lots < 0.01;

  return {
    valid: true,
    lots: roundTo(lots, 2),
    riskPerLot,
    actualRiskDollar,
    tooSmallWarning,
    bufferDangerWarning: isBufferDanger([riskDollar, actualRiskDollar], bufferRemaining),
  };
}

/* ------------------------------------------------------------------------------------------------
 * Account -> Default Mode Suggestion
 * ---------------------------------------------------------------------------------------------- */

const FUTURES_SYMBOLS = new Set(["MNQ", "NQ", "MES", "ES", "MGC", "GC", "MCL", "CL", "YM", "MYM", "RTY", "M2K"]);
const FOREX_SYMBOLS = new Set(["XAUUSD", "EURUSD", "GBPUSD", "USDJPY", "US100", "US30", "NAS100", "GBP/USD", "EUR/USD"]);

/** Suggests the default calculator tab for an account based on its name and configured quickAssets. */
export function suggestCalculatorMode(
  account: Pick<Account, "name" | "rules"> | null | undefined,
): CalculatorMode {
  if (!account) return "futures";
  const name = account.name.toLowerCase();
  if (/\bvest\b|perp|hyperliquid|bybit|binance|okx/.test(name)) return "perps";
  if (/topstep|bulenox|apex|take\s*profit|my\s*funded\s*futures|tradovate|rithmic/.test(name)) return "futures";
  if (/ftmo|funded\s*next|funding\s*pips|5ers|e8|forex|cfd|mt[45]/.test(name)) return "forex";

  const assets = (account.rules?.quickAssets ?? []).map((a) => a.toUpperCase());
  if (assets.some((a) => a.includes("-PERP") || a.endsWith("USDT"))) return "perps";
  if (assets.some((a) => FUTURES_SYMBOLS.has(a))) return "futures";
  if (assets.some((a) => FOREX_SYMBOLS.has(a))) return "forex";

  return "futures";
}
