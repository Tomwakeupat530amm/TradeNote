import type { Account } from "@/store/useAccountStore";
import type { Trade } from "@/store/useTradeStore";
import type { AccountCoachContext, AggregatedTradingHabits } from "@/lib/aiCoachAggregator";
import { accountResetOverride, computePropRiskSnapshot, resolveBrokerMatch, type PropRiskPayout } from "@/lib/propRisk";
import { hasConfiguredAccountRisk, isRatedForR, rMultiple } from "@/lib/risk";
import { calculateAccount1RRisk } from "@/lib/riskEngine";
import { fallbackTimeZone } from "@/lib/tradingDay";
import { EMPTY_VALUE, formatMoney, formatR } from "@/lib/format";

export interface GeminiProPromptInput {
  locale: "en" | "vi";
  aggregated: AggregatedTradingHabits;
  trades: readonly Trade[];
  timeZone?: string | null;
  maxRecentTrades?: number;
}

const DEFAULT_MAX_RECENT_TRADES = 50;
const MAX_NOTE_CELL_LENGTH = 100;

/**
 * Derives full `AccountCoachContext` (prop-risk buffer, balance, 1R, daily cap, reset override)
 * for `aggregateTradingHabits` from the active account, its trades, payouts, and timezone.
 */
export function buildAccountCoachContext(
  account: Account | null | undefined,
  trades: readonly Trade[],
  payouts: readonly PropRiskPayout[],
  tz?: string | null,
): AccountCoachContext {
  const effectiveTz = tz || fallbackTimeZone();
  if (!account) {
    return { tz: effectiveTz };
  }

  const override = accountResetOverride(account);
  const rules = account.rules;
  const hasDrawdownRule =
    typeof rules?.trailingMaxDrawdown === "number" &&
    Number.isFinite(rules.trailingMaxDrawdown) &&
    rules.trailingMaxDrawdown > 0;

  let currentBalance: number | undefined;
  let remainingBuffer: number | undefined;

  if (hasDrawdownRule) {
    const snapshot = computePropRiskSnapshot(trades, account, {
      tz: effectiveTz,
      override,
      payouts,
    });
    if (Number.isFinite(snapshot.currentBalance)) currentBalance = snapshot.currentBalance;
    if (Number.isFinite(snapshot.bufferRemaining)) remainingBuffer = snapshot.bufferRemaining;
  } else if (typeof account.initialBalance === "number" && Number.isFinite(account.initialBalance)) {
    const accountTrades = trades.filter((t) => t.accountId === account.id);
    const accountPayouts = payouts.filter(
      (p) => p.accountId === account.id && typeof p.amount === "number" && Number.isFinite(p.amount) && p.amount > 0,
    );
    const tradingPnl = accountTrades.reduce((sum, t) => sum + t.pnl, 0);
    const totalPayouts = accountPayouts.reduce((sum, p) => sum + p.amount, 0);
    currentBalance = resolveBrokerMatch(account)
      ? computePropRiskSnapshot(trades, account, { tz: effectiveTz, override, payouts }).currentBalance
      : account.initialBalance + tradingPnl - totalPayouts;
  }

  const accountRisk1R = hasConfiguredAccountRisk(account) ? calculateAccount1RRisk(account).riskDollar : undefined;
  const profitTarget =
    typeof rules?.profitTarget === "number" && Number.isFinite(rules.profitTarget) && rules.profitTarget > 0
      ? rules.profitTarget
      : undefined;
  const maxTradesPerDay =
    typeof rules?.maxTradesPerDay === "number" && Number.isFinite(rules.maxTradesPerDay) && rules.maxTradesPerDay > 0
      ? Math.round(rules.maxTradesPerDay)
      : undefined;

  return {
    name: account.name,
    type: account.type,
    drawdownMode: rules?.drawdownMode,
    initialBalance: Number.isFinite(account.initialBalance) ? account.initialBalance : undefined,
    currentBalance,
    maxDrawdown: hasDrawdownRule ? rules.trailingMaxDrawdown : undefined,
    remainingBuffer,
    profitTarget,
    accountRisk1R,
    maxTradesPerDay,
    tz: effectiveTz,
    resetOverride: override,
  };
}

function formatTradeTimestamp(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso || EMPTY_VALUE;
  try {
    return new Intl.DateTimeFormat("sv-SE", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).format(date);
  } catch {
    return date.toISOString().replace("T", " ").slice(0, 19);
  }
}

function sanitizeCell(value: string | null | undefined, maxLen = MAX_NOTE_CELL_LENGTH): string {
  if (!value) return EMPTY_VALUE;
  const cleaned = value.replace(/[\r\n]+/g, " ").replace(/\|/g, "/").trim();
  if (!cleaned) return EMPTY_VALUE;
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

function formatTradeR(trade: Trade): string {
  if (!isRatedForR(trade)) return EMPTY_VALUE;
  const r = rMultiple(trade.pnl, trade.riskAmount);
  return r === null ? EMPTY_VALUE : formatR(r, { decimals: 2, sign: "always" });
}

/**
 * Builds a clean, high-signal Markdown prompt in `en` or `vi` that the trader can copy-paste
 * directly into personal Gemini Pro web chat (gemini.google.com) at zero API cost.
 * Includes Risk Manager instructions, full account & aggregated metrics, and a compact
 * anonymized execution table (up to the latest 50 trades).
 */
export function buildGeminiProCopyPrompt({
  locale,
  aggregated,
  trades,
  timeZone,
  maxRecentTrades = DEFAULT_MAX_RECENT_TRADES,
}: GeminiProPromptInput): string {
  const isEn = locale === "en";
  const tz = timeZone || fallbackTimeZone();
  const limit = Math.max(1, Math.min(200, Math.floor(maxRecentTrades)));

  const chronological = [...trades].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  const recentTrades = chronological.slice(-limit);

  const ctx = aggregated.accountContext;
  const accountLines: string[] = [];
  if (aggregated.accountName) accountLines.push(`- ${isEn ? "Account" : "Tài khoản"}: ${aggregated.accountName}`);
  if (aggregated.accountType) accountLines.push(`- ${isEn ? "Type" : "Loại tài khoản"}: ${aggregated.accountType}`);
  if (aggregated.drawdownMode) {
    accountLines.push(`- ${isEn ? "Drawdown Mode" : "Chế độ Drawdown"}: ${aggregated.drawdownMode}`);
  }
  if (ctx?.initialBalance !== undefined) {
    accountLines.push(`- ${isEn ? "Initial Balance" : "Vốn ban đầu"}: ${formatMoney(ctx.initialBalance)}`);
  }
  if (ctx?.currentBalance !== undefined) {
    accountLines.push(`- ${isEn ? "Current Balance" : "Số dư hiện tại"}: ${formatMoney(ctx.currentBalance)}`);
  }
  if (ctx?.maxDrawdown !== undefined) {
    accountLines.push(`- ${isEn ? "Max Drawdown" : "Drawdown tối đa"}: ${formatMoney(ctx.maxDrawdown)}`);
  }
  if (ctx?.remainingBuffer !== undefined) {
    accountLines.push(`- ${isEn ? "Remaining Buffer" : "Vùng đệm còn lại"}: ${formatMoney(ctx.remainingBuffer)}`);
  }
  if (ctx?.profitTarget !== undefined) {
    accountLines.push(`- ${isEn ? "Profit Target" : "Mục tiêu lợi nhuận"}: ${formatMoney(ctx.profitTarget)}`);
  }
  if (ctx?.accountRisk1R !== undefined) {
    accountLines.push(`- ${isEn ? "Account 1R Risk" : "Mức rủi ro 1R"}: ${formatMoney(ctx.accountRisk1R)}`);
  }
  if (ctx?.maxTradesPerDay !== undefined) {
    accountLines.push(`- ${isEn ? "Max Trades/Day Rule" : "Giới hạn lệnh/ngày"}: ${ctx.maxTradesPerDay}`);
  }

  const tableHeader = isEn
    ? "| Timestamp | Asset | Side | Net PnL | Fee | R | Mistake | Notes |\n|---|---|---|---|---|---|---|---|"
    : "| Thời gian | Mã | Chiều | Net PnL | Phí | R | Lỗi | Ghi chú |\n|---|---|---|---|---|---|---|---|";

  const tableRows = recentTrades.map((t) => {
    const ts = formatTradeTimestamp(t.date, tz);
    const asset = sanitizeCell(t.asset, 32);
    const side = t.side === "Long" || t.side === "Short" ? t.side : EMPTY_VALUE;
    const netPnl = formatMoney(t.pnl, { decimals: 2, sign: "always" });
    const feeVal = typeof t.fee === "number" && Number.isFinite(t.fee) ? formatMoney(t.fee, { decimals: 2 }) : EMPTY_VALUE;
    const rText = formatTradeR(t);
    const mistake =
      t.mistake && t.mistake !== "None" && t.mistake !== "Unrated" ? sanitizeCell(t.mistake, 40) : EMPTY_VALUE;
    const notes = sanitizeCell(t.notes, MAX_NOTE_CELL_LENGTH);
    return `| ${ts} | ${asset} | ${side} | ${netPnl} | ${feeVal} | ${rText} | ${mistake} | ${notes} |`;
  });

  const metricsJson = JSON.stringify(aggregated, null, 2);

  if (isEn) {
    return [
      "# Role & Objective",
      "Act as a Senior Prop Firm Risk Manager and Quantitative Trading Coach auditing my live prop/futures/perps execution log.",
      "Do NOT give generic platitudes or vague setup advice. Cite exact dollar amounts (to cents), R multiples, fee drag (`feeInR`), rapid re-entry bursts (`quickRevengeCount` <= 5m), premature exits (`smallWinsCount` < 0.3R), oversized losses (`oversizedLossesCount` < -1.2R), `exitReasonBreakdown`, `cleanEdge`, `weekdayBreakdown`, and remaining drawdown buffer.",
      "Note: `avgLossR` is stored as a positive magnitude (e.g., `1.15` means `-1.15R` average loss).",
      "",
      "## Required Output",
      "1. **The Big Leak**: Exact #1 capital/buffer drain with dollar, R, and behavioral root cause.",
      "2. **Your Real Edge**: Exact instrument, Long/Short side, session, weekday, and exit discipline generating positive expectancy.",
      "3. **What-If Simulation**: Recalculated net PnL, remaining buffer, and progress toward profit target if the #1 leak is removed.",
      "4. **Hard Action Rules for Next Week**: Concrete numeric rules (max trades/day or session, mandatory cooldown minutes after a loss, exit/R floor, and fee cap).",
      "",
      ...(accountLines.length > 0 ? ["## Account & Risk Snapshot", ...accountLines, ""] : []),
      "## Aggregated Performance Metrics (JSON)",
      "```json",
      metricsJson,
      "```",
      "",
      `## Recent Execution Log (Latest ${recentTrades.length} of ${trades.length} trades, TZ: ${tz})`,
      tableHeader,
      ...tableRows,
    ].join("\n");
  }

  return [
    "# Vai trò & Mục tiêu",
    "Hãy đóng vai Trưởng phòng Quản trị Rủi ro Quỹ Prop (Senior Prop Firm Risk Manager) kiêm Chuyên gia Kiểm toán Hiệu suất Định lượng để phân tích nhật ký giao dịch của tôi.",
    "KHÔNG nói đạo lý chung chung và KHÔNG dùng lý thuyết mơ hồ về setup. Mọi kết luận phải dẫn số liệu chính xác (USD tới 2 chữ số thập phân, hệ số R, tỷ trọng phí `feeInR`, chuỗi vào lệnh cay cú nhanh `quickRevengeCount` <= 5 phút, lệnh chốt non `smallWinsCount` < 0.3R, lệnh lỗ vượt chuẩn `oversizedLossesCount` < -1.2R, `exitReasonBreakdown`, `cleanEdge`, `weekdayBreakdown` và vùng đệm drawdown còn lại).",
    "Lưu ý: `avgLossR` là độ lớn mang dấu dương (ví dụ `1.15` nghĩa là mức thua trung bình `-1.15R`).",
    "",
    "## Cấu trúc phân tích yêu cầu",
    "1. **Lỗ hổng lớn nhất (The Big Leak)**: Khoản rò rỉ vốn/vùng đệm lớn nhất kèm con số USD, hệ số R và nguyên nhân hành vi.",
    "2. **Thế mạnh thực sự (Your Real Edge)**: Chính xác mã tài sản, chiều Long/Short, phiên giao dịch, ngày trong tuần và kiểu thoát lệnh đang tạo kỳ vọng dương.",
    "3. **Mô phỏng What-If**: Tính lại Net PnL, vùng đệm còn lại và tiến độ chạm mục tiêu lợi nhuận nếu cắt bỏ lỗ hổng số 1.",
    "4. **Quy tắc hành động cứng cho tuần tới**: Quy tắc định lượng có con số cụ thể (trần số lệnh/ngày hoặc phiên, số phút nghỉ bắt buộc sau lệnh thua, ngưỡng chốt lời/cắt lỗ theo R và ngưỡng phí tối đa).",
    "",
    ...(accountLines.length > 0 ? ["## Thông số Tài khoản & Quản trị Rủi ro", ...accountLines, ""] : []),
    "## Dữ liệu Thống kê Tổng hợp (JSON)",
    "```json",
    metricsJson,
    "```",
    "",
    `## Bảng Lệnh Gần Nhất (${recentTrades.length}/${trades.length} lệnh mới nhất, múi giờ: ${tz})`,
    tableHeader,
    ...tableRows,
  ].join("\n");
}
