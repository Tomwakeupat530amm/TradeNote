import { describe, it, expect } from "vitest";
import { findLikelyManualDuplicates, rootSymbol, type ExistingTrade } from "@/lib/csvImport/duplicates";
import { parseCsvImport } from "@/lib/csvImport";

const row = { asset: "MNQH7", pnl: -405.64, grossPnl: -400, date: "2026-12-21T15:00:00.000Z", externalId: "rithmic:1" };
const manual: ExistingTrade = { accountId: "a", asset: "MNQ", pnl: -400, date: "2026-12-21T14:00:00.000Z" };
const run = (rows = [row], existing = [manual]) =>
  [...findLikelyManualDuplicates(rows, existing, { accountId: "a", tz: "UTC" }).keys()];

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

  it("pairs a log typed after the 17:00 reset, marked late", () => {
    // Closed Monday 14:00 CT, logged Monday 20:00 CT (Tuesday's session).
    const hidden = findLikelyManualDuplicates(
      [{ ...row, date: "2026-12-21T20:00:00.000Z" }],
      [{ ...manual, date: "2026-12-22T02:00:00.000Z" }],
      { accountId: "a", tz: "UTC", resetOverride: { resetTime: "17:00", resetTz: "America/Chicago" } },
    );
    expect([...hidden]).toEqual([[0, true]]);
  });

  it("does not pair a log two sessions later or one session before", () => {
    expect(run([row], [{ ...manual, date: "2026-12-23T14:00:00.000Z" }])).toEqual([]);
    expect(run([row], [{ ...manual, date: "2026-12-20T23:00:00.000Z" }])).toEqual([]);
  });

  it("prefers the same day over a nearer amount the next day, one row per log", () => {
    const later = { ...manual, date: "2026-12-22T14:00:00.000Z" };
    const nextDayRow = { ...row, date: "2026-12-22T15:00:00.000Z" };
    // One log on the 22nd: the row of the 22nd takes it, not the nearer-amount row of the 21st.
    expect(run([{ ...row, grossPnl: -400 }, { ...nextDayRow, grossPnl: -410 }], [later])).toEqual([1]);
    expect(run([row, row], [later])).toEqual([0]);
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

describe("source account", () => {
  it("keeps one FIFO per account for raw fills", () => {
    const csv = [
      "symbol,account,side,price,qty,fee,time,fillId",
      "BTC-PERP,A,buy,100,1,0,2026-12-21T10:00:00Z,1",
      "BTC-PERP,B,sell,110,1,0,2026-12-21T11:00:00Z,2",
    ].join("\n");
    const res = parseCsvImport(csv, { accountId: "x", adapter: "vest_fills" });
    expect(res.trades).toEqual([]);
    expect(res.openFillsCount).toBe(2);
    expect(res.openFillsSymbols).toEqual(["BTC-PERP"]);
  });
});

describe("IDs of rows without a broker ID", () => {
  const line = (account: string) => `MNQ 03-27,${account},Long,1,2026-12-21 15:00:00,-400,0`;
  const ids = (accounts: string[]) => {
    const csv = ["Instrument,Account,Market pos.,Qty,Exit time,Profit,Commission", ...accounts.map(line)].join("\n");
    return parseCsvImport(csv, { accountId: "x" })
      .trades.map((t) => `${t.sourceAccount} ${t.externalId}`)
      .sort();
  };

  it("do not change when the accounts are exported in another order", () => {
    expect(ids(["A", "B", "B"])).toEqual(ids(["B", "B", "A"]));
    expect(ids(["A", "B"])).toEqual(ids(["B", "A"]));
  });
});
