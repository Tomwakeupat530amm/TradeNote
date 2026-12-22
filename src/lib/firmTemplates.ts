import type { AccountRules, ScalingTier } from "@/store/useAccountStore";

export type FirmTemplateId =
  | "custom"
  | "vest_1step_5k"
  | "vest_1step_25k"
  | "vest_1step_10k"
  | "vest_instant_5k"
  | "vest_instant_25k"
  | "topstep_50k"
  | "topstep_100k"
  | "bulenox_opt1_50k"
  | "bulenox_opt2_50k"
  | "bulenox_master_opt1_50k"
  | "bulenox_master_opt2_50k"
  | "bulenox_fasttrack_opt1_50k"
  | "bulenox_momentum_opt1_50k"
  | "apex_50k_eod"
  | "apex_50k_intraday"
  | "ftmo_100k"
  | "fundednext_stellar_1step"
  | "fundingpips_50k";

export interface FirmSimulatorDefaults {
  payoutTarget: number;
  payoutSize: number;
  minDays: number;
  evalFee: number;
  consistencyPayoutTarget?: number;
  consistencyPayoutSize?: number;
  consistencyMinDays?: number;
  /** Payout consistency rule when it differs from the account's own rules (e.g. applies to Master payouts only). */
  consistencyPercent?: number;
}

export interface FirmTemplate {
  id: FirmTemplateId;
  name: string;
  firm: string;
  platform: string;
  status: "Challenge" | "Funded" | "Personal";
  initialBalance: number;
  rules: AccountRules;
  simulator?: FirmSimulatorDefaults;
  /** Purchase price for templates without simulator numbers. */
  fee?: number;
  /** Message key under Accounts.template_note, shown with a link to `sourceUrl`. */
  note?: "vest_1step" | "bulenox_master_eod" | "bulenox_fasttrack" | "bulenox_momentum";
  sourceUrl?: string;
}

// Source: bulenox-help-2026-12-22.txt, "Dynamic Scaling Plan" (minis, by profit above the starting balance).
export const BULENOX_SCALING: Readonly<Record<number, readonly ScalingTier[]>> = {
  25000: [{ upTo: 1500, max: 2 }, { upTo: null, max: 3 }],
  50000: [{ upTo: 1500, max: 2 }, { upTo: 4000, max: 4 }, { upTo: null, max: 7 }],
  100000: [{ upTo: 2000, max: 3 }, { upTo: 3000, max: 5 }, { upTo: 5000, max: 8 }, { upTo: null, max: 12 }],
  150000: [{ upTo: 4000, max: 5 }, { upTo: 8000, max: 8 }, { upTo: 12000, max: 10 }, { upTo: null, max: 15 }],
};

/** Minis allowed now, and the profit still needed for the next step. Null without a usable scaling table. */
export function contractLimit(
  scaling: AccountRules["scaling"],
  profit: number,
): { max: number; next: { max: number; need: number } | null } | null {
  if (!Array.isArray(scaling) || scaling.length === 0 || !Number.isFinite(profit)) return null;
  const found = scaling.findIndex((tier) => tier.upTo === null || profit <= tier.upTo);
  const i = found === -1 ? scaling.length - 1 : found;
  const { upTo, max } = scaling[i];
  const above = scaling[i + 1];
  // Tables step in whole dollars ("Up to $1,500", then "$1,501+").
  const next = above && upTo !== null ? { max: above.max, need: Math.ceil(upTo + 1 - profit) } : null;
  return { max, next };
}

const VEST_DOCS = "https://docs.vestmarkets.com/vest-capital/account-tiers";
const BULENOX_SITE = "https://bulenox.com/help-center/master";

// Source: vest-loss-limits.md, vest-account-tiers.md. Static floor, no hard daily limit, day ends 18:00 ET.
const VEST_RULES: AccountRules = {
  drawdownMode: "Static",
  trailingMaxDrawdown: 0,
  trailingLockMode: "none",
  maxPositions: 10,
  consistencyPercent: 0,
  consistencyResetOnPayout: false,
  maxDailyLossType: "$",
  resetTime: "18:00",
  resetTz: "America/New_York",
  defaultRiskType: "%",
  defaultRiskValue: 5,
  riskBase: "drawdown",
  enableHardStop: false,
  dailyLossAlertThreshold: 80,
  quickAssets: ["NAS100-PERP", "BTC-PERP", "ETH-PERP", "SOL-PERP", "XAU-PERP"],
};

// Source: bulenox-help-2026-12-22.txt. Master-level: drawdown locks at start + $100.
const BULENOX_FUNDED_RULES: AccountRules = {
  trailingMaxDrawdown: 2500,
  trailingLockMode: "starting_balance_plus",
  trailingLockOffset: 100,
  profitTarget: 0,
  maxPositions: 7,
  consistencyPercent: 40,
  consistencyResetOnPayout: true,
  maxDailyLossType: "$",
  resetTime: "17:00",
  resetTz: "America/Chicago",
  defaultRiskType: "%",
  defaultRiskValue: 5,
  riskBase: "drawdown",
  enableHardStop: false,
  dailyLossAlertThreshold: 80,
  quickAssets: ["MNQ", "NQ", "MES", "ES", "MGC", "GC"],
};

export const FIRM_TEMPLATES: readonly FirmTemplate[] = [
  {
    id: "custom",
    name: "Custom",
    firm: "Custom",
    platform: "",
    status: "Challenge",
    initialBalance: 50000,
    rules: {
      drawdownMode: "Intraday",
      trailingMaxDrawdown: 2000,
      trailingLockMode: "none",
      profitTarget: 3000,
      maxPositions: 10,
      consistencyPercent: 0,
      consistencyResetOnPayout: false,
      maxDailyLoss: 500,
      maxDailyLossType: "$",
      defaultRiskType: "%",
      defaultRiskValue: 5,
      riskBase: "drawdown",
      enableHardStop: false,
      dailyLossAlertThreshold: 80,
      quickAssets: ["MNQ", "NQ", "MES", "ES", "XAUUSD", "EURUSD"],
    },
  },
  {
    id: "vest_1step_5k",
    name: "Vest 1-Step $5K",
    firm: "Vest",
    platform: "Vest",
    status: "Challenge",
    initialBalance: 5000,
    note: "vest_1step",
    sourceUrl: VEST_DOCS,
    rules: {
      drawdownMode: "Static",
      trailingMaxDrawdown: 300,
      trailingLockMode: "none",
      profitTarget: 500,
      maxPositions: 10,
      consistencyPercent: 0,
      consistencyResetOnPayout: false,
      maxDailyLoss: undefined,
      maxDailyLossType: "$",
      resetTime: "18:00",
      resetTz: "America/New_York",
      defaultRiskType: "%",
      defaultRiskValue: 5,
      riskBase: "drawdown",
      enableHardStop: false,
      dailyLossAlertThreshold: 80,
      quickAssets: ["NAS100-PERP", "BTC-PERP", "ETH-PERP", "SOL-PERP", "XAU-PERP"],
    },
    simulator: {
      payoutTarget: 500,
      payoutSize: 500,
      minDays: 5,
      evalFee: 90,
    },
  },
  {
    id: "vest_1step_25k",
    name: "Vest 1-Step $25K",
    firm: "Vest",
    platform: "Vest",
    status: "Challenge",
    initialBalance: 25000,
    note: "vest_1step",
    sourceUrl: VEST_DOCS,
    rules: {
      drawdownMode: "Static",
      trailingMaxDrawdown: 1500,
      trailingLockMode: "none",
      profitTarget: 2500,
      maxPositions: 10,
      consistencyPercent: 0,
      consistencyResetOnPayout: false,
      maxDailyLoss: undefined,
      maxDailyLossType: "$",
      resetTime: "18:00",
      resetTz: "America/New_York",
      defaultRiskType: "%",
      defaultRiskValue: 5,
      riskBase: "drawdown",
      enableHardStop: false,
      dailyLossAlertThreshold: 80,
      quickAssets: ["NAS100-PERP", "BTC-PERP", "ETH-PERP", "SOL-PERP", "XAU-PERP"],
    },
    simulator: {
      payoutTarget: 2000,
      payoutSize: 2000,
      minDays: 5,
      evalFee: 430,
    },
  },
  {
    id: "vest_1step_10k",
    name: "Vest 1-Step $10K",
    firm: "Vest",
    platform: "Vest",
    status: "Challenge",
    initialBalance: 10000,
    fee: 180,
    note: "vest_1step",
    sourceUrl: VEST_DOCS,
    rules: { ...VEST_RULES, trailingMaxDrawdown: 600, profitTarget: 1000 },
  },
  {
    id: "vest_instant_5k",
    name: "Vest Instant $5K",
    firm: "Vest",
    platform: "Vest",
    status: "Funded",
    initialBalance: 5000,
    fee: 200,
    rules: { ...VEST_RULES, trailingMaxDrawdown: 200, profitTarget: 0, payoutProgram: "vest_funded", profitSplit: 95 },
  },
  {
    id: "vest_instant_25k",
    name: "Vest Instant $25K",
    firm: "Vest",
    platform: "Vest",
    status: "Funded",
    initialBalance: 25000,
    rules: {
      drawdownMode: "Static",
      trailingMaxDrawdown: 1000,
      trailingLockMode: "none",
      profitTarget: 0,
      payoutProgram: "vest_funded",
      profitSplit: 95,
      maxPositions: 10,
      consistencyPercent: 0,
      consistencyResetOnPayout: false,
      maxDailyLoss: undefined,
      maxDailyLossType: "$",
      resetTime: "18:00",
      resetTz: "America/New_York",
      defaultRiskType: "%",
      defaultRiskValue: 5,
      riskBase: "drawdown",
      enableHardStop: false,
      dailyLossAlertThreshold: 80,
      quickAssets: ["NAS100-PERP", "BTC-PERP", "ETH-PERP", "SOL-PERP", "XAU-PERP"],
    },
    simulator: {
      payoutTarget: 1500,
      payoutSize: 1500,
      minDays: 5,
      evalFee: 1000,
    },
  },
  {
    id: "topstep_50k",
    name: "Topstep $50K",
    firm: "Topstep",
    platform: "Topstep",
    status: "Challenge",
    initialBalance: 50000,
    rules: {
      drawdownMode: "End of Day",
      trailingMaxDrawdown: 2000,
      trailingLockMode: "starting_balance",
      profitTarget: 3000,
      maxPositions: 5,
      consistencyPercent: 50,
      consistencyResetOnPayout: true,
      maxDailyLoss: 1000,
      maxDailyLossType: "$",
      resetTime: "17:00",
      resetTz: "America/Chicago",
      defaultRiskType: "%",
      defaultRiskValue: 5,
      riskBase: "drawdown",
      enableHardStop: false,
      dailyLossAlertThreshold: 80,
      quickAssets: ["MNQ", "NQ", "MES", "ES", "MGC", "GC"],
    },
    simulator: {
      payoutTarget: 3000,
      payoutSize: 2000,
      minDays: 5,
      evalFee: 49,
      consistencyPayoutTarget: 3000,
      consistencyPayoutSize: 3000,
      consistencyMinDays: 3,
    },
  },
  {
    id: "topstep_100k",
    name: "Topstep $100K",
    firm: "Topstep",
    platform: "Topstep",
    status: "Challenge",
    initialBalance: 100000,
    rules: {
      drawdownMode: "End of Day",
      trailingMaxDrawdown: 3000,
      trailingLockMode: "starting_balance",
      profitTarget: 6000,
      maxPositions: 10,
      consistencyPercent: 50,
      consistencyResetOnPayout: true,
      maxDailyLoss: 2000,
      maxDailyLossType: "$",
      resetTime: "17:00",
      resetTz: "America/Chicago",
      defaultRiskType: "%",
      defaultRiskValue: 5,
      riskBase: "drawdown",
      enableHardStop: false,
      dailyLossAlertThreshold: 80,
      quickAssets: ["MNQ", "NQ", "MES", "ES", "MGC", "GC"],
    },
    simulator: {
      payoutTarget: 3000,
      payoutSize: 3000,
      minDays: 5,
      evalFee: 99,
      consistencyPayoutTarget: 4000,
      consistencyPayoutSize: 4000,
      consistencyMinDays: 3,
    },
  },
  {
    id: "bulenox_opt1_50k",
    name: "Bulenox Option 1 $50K",
    firm: "Bulenox",
    platform: "Bulenox",
    status: "Challenge",
    initialBalance: 50000,
    rules: {
      drawdownMode: "Intraday",
      trailingMaxDrawdown: 2500,
      trailingLockMode: "none",
      profitTarget: 3000,
      maxPositions: 7,
      consistencyPercent: 0,
      consistencyResetOnPayout: false,
      maxDailyLoss: undefined,
      maxDailyLossType: "$",
      resetTime: "17:00",
      resetTz: "America/Chicago",
      defaultRiskType: "%",
      defaultRiskValue: 5,
      riskBase: "drawdown",
      enableHardStop: false,
      dailyLossAlertThreshold: 80,
      quickAssets: ["MNQ", "NQ", "MES", "ES", "MGC", "GC"],
    },
    simulator: {
      payoutTarget: 3000,
      payoutSize: 1500,
      minDays: 10,
      evalFee: 85,
      consistencyPayoutTarget: 3000,
      consistencyPayoutSize: 1500,
      consistencyMinDays: 10,
      consistencyPercent: 40,
    },
  },
  {
    id: "bulenox_opt2_50k",
    name: "Bulenox Option 2 $50K (EOD)",
    firm: "Bulenox",
    platform: "Bulenox",
    status: "Challenge",
    initialBalance: 50000,
    rules: {
      drawdownMode: "End of Day",
      trailingMaxDrawdown: 2500,
      trailingLockMode: "none",
      profitTarget: 3000,
      maxPositions: 7,
      consistencyPercent: 0,
      consistencyResetOnPayout: false,
      maxDailyLoss: 1100,
      maxDailyLossType: "$",
      scaling: [...BULENOX_SCALING[50000]],
      resetTime: "17:00",
      resetTz: "America/Chicago",
      defaultRiskType: "%",
      defaultRiskValue: 5,
      riskBase: "drawdown",
      enableHardStop: false,
      dailyLossAlertThreshold: 80,
      quickAssets: ["MNQ", "NQ", "MES", "ES", "MGC", "GC"],
    },
    simulator: {
      payoutTarget: 3000,
      payoutSize: 1500,
      minDays: 10,
      evalFee: 85,
      consistencyPayoutTarget: 3000,
      consistencyPayoutSize: 1500,
      consistencyMinDays: 10,
      consistencyPercent: 40,
    },
  },
  {
    id: "bulenox_master_opt1_50k",
    name: "Bulenox Master Option 1 $50K",
    firm: "Bulenox",
    platform: "Bulenox",
    status: "Funded",
    initialBalance: 50000,
    fee: 148,
    rules: { ...BULENOX_FUNDED_RULES, payoutProgram: "bulenox_master", drawdownMode: "Intraday" },
  },
  {
    id: "bulenox_master_opt2_50k",
    name: "Bulenox Master Option 2 $50K (EOD)",
    firm: "Bulenox",
    platform: "Bulenox",
    status: "Funded",
    initialBalance: 50000,
    fee: 148,
    note: "bulenox_master_eod",
    sourceUrl: BULENOX_SITE,
    rules: { ...BULENOX_FUNDED_RULES, payoutProgram: "bulenox_master", drawdownMode: "End of Day", maxDailyLoss: 1100, scaling: [...BULENOX_SCALING[50000]] },
  },
  {
    id: "bulenox_fasttrack_opt1_50k",
    name: "Bulenox Fast Track Option 1 $50K",
    firm: "Bulenox",
    platform: "Bulenox",
    status: "Funded",
    initialBalance: 50000,
    fee: 488,
    note: "bulenox_fasttrack",
    sourceUrl: BULENOX_SITE,
    rules: { ...BULENOX_FUNDED_RULES, payoutProgram: "bulenox_fast_track", drawdownMode: "Intraday", trailingMaxDrawdown: 2000, consistencyPercent: 20 },
  },
  {
    id: "bulenox_momentum_opt1_50k",
    name: "Bulenox Momentum Master Option 1 $50K",
    firm: "Bulenox",
    platform: "Bulenox",
    status: "Funded",
    initialBalance: 50000,
    fee: 143,
    note: "bulenox_momentum",
    sourceUrl: BULENOX_SITE,
    rules: { ...BULENOX_FUNDED_RULES, payoutProgram: "bulenox_momentum", drawdownMode: "Intraday", trailingMaxDrawdown: 2000, consistencyPercent: 35 },
  },
  {
    id: "apex_50k_eod",
    name: "Apex $50K (EOD)",
    firm: "Apex",
    platform: "Apex Trader Funding",
    status: "Challenge",
    initialBalance: 50000,
    rules: {
      drawdownMode: "End of Day",
      trailingMaxDrawdown: 2500,
      trailingLockMode: "starting_balance_plus",
      trailingLockOffset: 100,
      profitTarget: 3000,
      maxPositions: 10,
      consistencyPercent: 30,
      consistencyResetOnPayout: true,
      maxDailyLoss: 1000,
      maxDailyLossType: "$",
      resetTime: "17:00",
      resetTz: "America/New_York",
      defaultRiskType: "%",
      defaultRiskValue: 5,
      riskBase: "drawdown",
      enableHardStop: false,
      dailyLossAlertThreshold: 80,
      quickAssets: ["MNQ", "NQ", "MES", "ES", "MGC", "GC"],
    },
    simulator: {
      payoutTarget: 2600,
      payoutSize: 2000,
      minDays: 8,
      evalFee: 80,
    },
  },
  {
    id: "apex_50k_intraday",
    name: "Apex $50K (Intraday)",
    firm: "Apex",
    platform: "Apex Trader Funding",
    status: "Challenge",
    initialBalance: 50000,
    rules: {
      drawdownMode: "Intraday",
      trailingMaxDrawdown: 2500,
      trailingLockMode: "starting_balance_plus",
      trailingLockOffset: 100,
      profitTarget: 3000,
      maxPositions: 10,
      consistencyPercent: 30,
      consistencyResetOnPayout: true,
      maxDailyLoss: undefined,
      maxDailyLossType: "$",
      resetTime: "17:00",
      resetTz: "America/New_York",
      defaultRiskType: "%",
      defaultRiskValue: 5,
      riskBase: "drawdown",
      enableHardStop: false,
      dailyLossAlertThreshold: 80,
      quickAssets: ["MNQ", "NQ", "MES", "ES", "MGC", "GC"],
    },
    simulator: {
      payoutTarget: 2600,
      payoutSize: 2000,
      minDays: 8,
      evalFee: 60,
    },
  },
  {
    id: "ftmo_100k",
    name: "FTMO $100K",
    firm: "FTMO",
    platform: "FTMO",
    status: "Challenge",
    initialBalance: 100000,
    rules: {
      drawdownMode: "Static",
      trailingMaxDrawdown: 10000,
      trailingLockMode: "none",
      profitTarget: 10000,
      maxPositions: 10,
      consistencyPercent: 0,
      consistencyResetOnPayout: false,
      maxDailyLoss: 5000,
      maxDailyLossType: "$",
      resetTime: "00:00",
      resetTz: "Europe/Prague",
      defaultRiskType: "%",
      defaultRiskValue: 5,
      riskBase: "drawdown",
      enableHardStop: false,
      dailyLossAlertThreshold: 80,
      quickAssets: ["XAUUSD", "EURUSD", "GBPUSD", "US100", "US30"],
    },
    simulator: {
      payoutTarget: 5000,
      payoutSize: 4000,
      minDays: 4,
      evalFee: 540,
    },
  },
  {
    id: "fundednext_stellar_1step",
    name: "FundedNext Stellar 1-Step $50K",
    firm: "FundedNext",
    platform: "FundedNext",
    status: "Challenge",
    initialBalance: 50000,
    rules: {
      drawdownMode: "Static",
      trailingMaxDrawdown: 3000,
      trailingLockMode: "none",
      profitTarget: 5000,
      maxPositions: 10,
      consistencyPercent: 0,
      consistencyResetOnPayout: false,
      maxDailyLoss: 1500,
      maxDailyLossType: "$",
      resetTime: "00:00",
      resetTz: "UTC",
      defaultRiskType: "%",
      defaultRiskValue: 5,
      riskBase: "drawdown",
      enableHardStop: false,
      dailyLossAlertThreshold: 80,
      quickAssets: ["XAUUSD", "EURUSD", "GBPUSD", "US100", "US30"],
    },
    simulator: {
      payoutTarget: 2500,
      payoutSize: 2000,
      minDays: 2,
      evalFee: 299,
    },
  },
  {
    id: "fundingpips_50k",
    name: "FundingPips $50K",
    firm: "FundingPips",
    platform: "FundingPips",
    status: "Challenge",
    initialBalance: 50000,
    rules: {
      drawdownMode: "Static",
      trailingMaxDrawdown: 5000,
      trailingLockMode: "none",
      profitTarget: 4000,
      maxPositions: 10,
      consistencyPercent: 0,
      consistencyResetOnPayout: false,
      maxDailyLoss: 2500,
      maxDailyLossType: "$",
      resetTime: "00:00",
      resetTz: "UTC",
      defaultRiskType: "%",
      defaultRiskValue: 5,
      riskBase: "drawdown",
      enableHardStop: false,
      dailyLossAlertThreshold: 80,
      quickAssets: ["XAUUSD", "EURUSD", "GBPUSD", "US100", "US30"],
    },
    simulator: {
      payoutTarget: 2500,
      payoutSize: 2000,
      minDays: 3,
      evalFee: 299,
    },
  },
];

export function getFirmTemplate(id: FirmTemplateId | string): FirmTemplate | undefined {
  return FIRM_TEMPLATES.find((t) => t.id === id);
}
