import { describe, expect, it } from "vitest";
import { parseTradeMessage } from "@/lib/telegram/parse";

describe("parseTradeMessage", () => {
  it.each([
    ["MNQ -120", "MNQ", -120, ""],
    ["btc-perp +85.5", "btc-perp", 85.5, ""],
    ["MNQ -120 vào vội", "MNQ", -120, "vào vội"],
    ["ES 250", "ES", 250, ""],
    ["  nq   -$1,234.50  tin ra\ndòng hai ", "nq", -1234.5, "tin ra\ndòng hai"],
    ["6E $-40", "6E", -40, ""],
    ["EUR/USD $12", "EUR/USD", 12, ""],
    ["MNQ 1.20", "MNQ", 1.2, ""],
    ["MNQ 1.5", "MNQ", 1.5, ""],
    ["MNQ 120.50", "MNQ", 120.5, ""],
    ["MNQ 120,5", "MNQ", 120.5, ""],
    ["MNQ -120,50 vào vội", "MNQ", -120.5, "vào vội"],
    ["MNQ $-120", "MNQ", -120, ""],
    ["MNQ -$120", "MNQ", -120, ""],
    ["MNQ +120", "MNQ", 120, ""],
    ["MNQ 120", "MNQ", 120, ""],
    ["MNQ 1,234,567", "MNQ", 1234567, ""],
  ])("accepts %j", (text, asset, pnl, note) => {
    expect(parseTradeMessage(text)).toEqual({ asset, pnl, note });
  });

  it.each([
    "", "MNQ", "-120", "120 -5", "MNQ abc", "MNQ -", "MNQ 0", "MNQ -0.00", "MNQ -120usd",
    "MNQ -1.200", "MNQ 1,200", "MNQ 2 -120", "MNQ -1 200", "MNQ -120 2 lots", "MNQ 2 - 120", "MNQ -1.200,50",
    "MNQ - 120", "MNQ --5", "MNQ 1e5", "MNQ Infinity", `MNQ ${"9".repeat(400)}`, "hello there",
  ])("refuses %j", (text) => {
    expect(parseTradeMessage(text)).toBeNull();
  });
});
