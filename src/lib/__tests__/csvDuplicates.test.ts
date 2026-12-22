import { describe, it, expect } from "vitest";
import { findLikelyManualDuplicates, rootSymbol, type ExistingTrade } from "@/lib/csvImport/duplicates";

const row = { asset: "MNQH7", pnl: -405.64, grossPnl: -400, date: "2026-12-21T15:00:00.000Z", externalId: "rithmic:1" };
const manual: ExistingTrade = { accountId: "a", asset: "MNQ", pnl: -400, date: "2026-12-21T14:00:00.000Z" };
const run = (rows = [row], existing = [manual]) =>
  [...findLikelyManualDuplicates(rows, existing, { accountId: "a", tz: "UTC" })];

describe("findLikelyManualDuplicates", () => {
  it("matches hand-logged -400 against gross and against net", () => {
    expect(run()).toEqual([0]);
    expect(run([{ ...row, grossPnl: null as never }])).toEqual([0]);
  });

  it("does not match another day, sign, account, symbol, amount or a CSV trade", () => {
    expect(run([row], [{ ...manual, date: "2026-12-20T14:00:00.000Z" }])).toEqual([]);
    expect(run([row], [{ ...manual, pnl: 400 }])).toEqual([]);
    expect(run([row], [{ ...manual, accountId: "b" }])).toEqual([]);
    expect(run([row], [{ ...manual, asset: "MES" }])).toEqual([]);
    expect(run([row], [{ ...manual, pnl: -300 }])).toEqual([]);
    expect(run([row], [{ ...manual, externalId: "rithmic:9" }])).toEqual([]);
  });

  it("matches a Telegram trade", () => {
    expect(run([row], [{ ...manual, externalId: "tg:1:2" }])).toEqual([0]);
  });

  it("hides only one row per manual trade, the nearest amount", () => {
    expect(run([row, row])).toEqual([0]);
    expect(run([{ ...row, grossPnl: -410, pnl: -415 }, row])).toEqual([1]);
  });

  it("reduces symbols to their root", () => {
    expect(["MNQH7", "MNQ 03-27", "BTC-PERP", "EU50", "NAS100-PERP"].map(rootSymbol)).toEqual([
      "MNQ",
      "MNQ",
      "BTC",
      "EU50",
      "NAS100",
    ]);
  });
});
