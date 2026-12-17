import { describe, it, expect } from "vitest";
import { aggregateTradingHabits } from "@/lib/aiCoachAggregator";
import { buildAccountCoachContext, buildGeminiProCopyPrompt } from "@/lib/aiCoachPrompt";
import { UNRATED } from "@/lib/psychology";
import type { Account } from "@/store/useAccountStore";
import type { Trade } from "@/store/useTradeStore";

function makeAccount(overrides: Partial<Account> = {}): Account {
  return {
    id: "acc-bv-5k",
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
    ...overrides,
  };
}

function makeTrade(idx: number, overrides: Partial<Trade> = {}): Trade {
  const sec = String(idx % 60).padStart(2, "0");
  const min = String(Math.floor(idx / 60) % 60).padStart(2, "0");
  return {
    id: `secret-trade-id-${idx}`,
    accountId: "acc-bv-5k",
    asset: "NDX-USD-PERP",
    lotSize: 0.5,
    pnl: idx % 2 === 0 ? 12.34 : -6.62,
    result: idx % 2 === 0 ? "Win" : "Loss",
    setup: UNRATED,
    confluences: [],
    emotion: "Calm",
    mistake: idx % 2 === 0 ? "None" : "Revenge Trading",
    notes: idx % 2 === 0 ? "Take Profit — Clean push" : "Stop Loss | impulse\nsecond line",
    screenshotPath: "user-123/private-shot.webp",
    externalId: `bv-ext-${idx}`,
    date: `2026-12-16T12:${min}:${sec}.000Z`,
    riskAmount: 10,
    rMultiple: idx % 2 === 0 ? 1.23 : -0.66,
    riskIsEstimated: false,
    session: "New York",
    side: idx % 2 === 0 ? "Long" : "Short",
    fee: 0.65,
    funding: 0,
    ...overrides,
  };
}

describe("buildAccountCoachContext", () => {
  it("extracts full prop-risk balance, buffer, 1R, target and maxTradesPerDay for Better Vest $5K", () => {
    const account = makeAccount();
    const trades = [makeTrade(0, { pnl: 30 }), makeTrade(1, { pnl: -12.5 })];
    const ctx = buildAccountCoachContext(account, trades, [], "UTC");

    expect(ctx.name).toBe("Better Vest $5K Eval");
    expect(ctx.type).toBe("Better Vest - Eval");
    expect(ctx.drawdownMode).toBe("Static");
    expect(ctx.initialBalance).toBe(5000);
    expect(ctx.currentBalance).toBe(5017.5);
    expect(ctx.maxDrawdown).toBe(250);
    expect(ctx.remainingBuffer).toBe(267.5);
    expect(ctx.profitTarget).toBe(500);
    expect(ctx.accountRisk1R).toBe(10);
    expect(ctx.maxTradesPerDay).toBe(5);
  });

  it("handles plain personal accounts without trailingMaxDrawdown cleanly without NaN", () => {
    const personal = makeAccount({
      id: "acc-personal",
      name: "Personal",
      type: "Personal",
      initialBalance: 1000,
      rules: {} as Account["rules"],
    });
    const trades = [makeTrade(0, { accountId: "acc-personal", pnl: 25.5 })];
    const ctx = buildAccountCoachContext(personal, trades, [], "UTC");

    expect(ctx.initialBalance).toBe(1000);
    expect(ctx.currentBalance).toBe(1025.5);
    expect(ctx.maxDrawdown).toBeUndefined();
    expect(ctx.remainingBuffer).toBeUndefined();
    expect(ctx.accountRisk1R).toBeUndefined();
  });
});

describe("buildGeminiProCopyPrompt", () => {
  it("builds EN markdown prompt with account snapshot, aggregated metrics, and anonymized table capped at 50 trades", () => {
    const account = makeAccount();
    const trades = Array.from({ length: 65 }, (_, i) => makeTrade(i));
    const ctx = buildAccountCoachContext(account, trades, [], "UTC");
    const aggregated = aggregateTradingHabits(trades, ctx, { tz: "UTC" });

    const prompt = buildGeminiProCopyPrompt({
      locale: "en",
      aggregated,
      trades,
      timeZone: "UTC",
    });

    expect(prompt).toContain("# Role & Objective");
    expect(prompt).toContain("## Account & Risk Snapshot");
    expect(prompt).toContain("$5,000.00");
    expect(prompt).toContain("## Aggregated Performance Metrics (JSON)");
    expect(prompt).toContain("## Recent Execution Log (Latest 50 of 65 trades, TZ: UTC)");
    expect(prompt).toContain("| Timestamp | Asset | Side | Net PnL | Fee | R | Mistake | Notes |");
    // Latest 50 trades -> rows 15..64, not row 0..14
    const tableLines = prompt.split("\n").filter((l) => l.startsWith("| 2026-12-16 "));
    expect(tableLines).toHaveLength(50);
    expect(tableLines[0]).toContain("12:00:15");
    expect(tableLines[49]).toContain("12:01:04");
    // Sanitized pipes & newlines
    expect(prompt).toContain("Stop Loss / impulse second line");
    // Anonymized: no internal IDs or screenshot paths
    expect(prompt).not.toContain("secret-trade-id-");
    expect(prompt).not.toContain("bv-ext-");
    expect(prompt).not.toContain("private-shot.webp");
    expect(prompt).not.toContain("acc-bv-5k");
  });

  it("builds VI markdown prompt with Vietnamese instructions and headers", () => {
    const account = makeAccount();
    const trades = [makeTrade(0), makeTrade(1)];
    const ctx = buildAccountCoachContext(account, trades, [], "Asia/Ho_Chi_Minh");
    const aggregated = aggregateTradingHabits(trades, ctx, { tz: "Asia/Ho_Chi_Minh" });

    const prompt = buildGeminiProCopyPrompt({
      locale: "vi",
      aggregated,
      trades,
      timeZone: "Asia/Ho_Chi_Minh",
    });

    expect(prompt).toContain("# Vai trò & Mục tiêu");
    expect(prompt).toContain("## Thông số Tài khoản & Quản trị Rủi ro");
    expect(prompt).toContain("## Bảng Lệnh Gần Nhất (2/2 lệnh mới nhất, múi giờ: Asia/Ho_Chi_Minh)");
    expect(prompt).toContain("| Thời gian | Mã | Chiều | Net PnL | Phí | R | Lỗi | Ghi chú |");
    expect(prompt).toContain("+$12.34");
    expect(prompt).toContain("-$6.62");
  });
});
