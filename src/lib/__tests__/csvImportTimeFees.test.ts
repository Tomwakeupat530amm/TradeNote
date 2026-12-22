import { describe, it, expect } from "vitest";
import { parseCsvImport } from "@/lib/csvImport";
import { tradingDayKey } from "@/lib/tradingDay";

const VN = "Asia/Ho_Chi_Minh";
const CT_SESSION = { resetTime: "17:00", resetTz: "America/Chicago" };
const TV_HEADER = "symbol,buyFillId,sellFillId,qty,buyPrice,sellPrice,pnl,boughtTimestamp,soldTimestamp";
const tv = (...rows: string[]) => [TV_HEADER, ...rows].join("\n");
const tvRow = (symbol: string, buy: number, sell: number, qty: number, pnl: string, exit = "10/15/2026 21:50:00") =>
  `${symbol},${buy},${sell},${qty},1,2,${pnl},10/15/2026 21:00:00,${exit}`;
const NT_HEADER = "Trade number,Instrument,Market pos.,Qty,Exit time,Profit,Commission";

const parse = (csv: string, extra: Partial<Parameters<typeof parseCsvImport>[1]> = {}) =>
  parseCsvImport(csv, { accountId: "a", ...extra });
const ids = (r: ReturnType<typeof parse>) => r.trades.map((t) => t.externalId);

describe("source time zone", () => {
  const csv = tv(
    tvRow("MNQZ6", 1, 2, 1, "$10.00", "10/15/2026 21:50:00"),
    tvRow("MNQZ6", 3, 4, 1, "$10.00", "10/15/2026 22:20:00"),
  );

  it("puts two UTC+7 evening trades in the same CT session", () => {
    const res = parse(csv, { sourceTimeZone: VN });
    expect(res.trades.map((t) => t.date)).toEqual(["2026-10-15T14:50:00.000Z", "2026-10-15T15:20:00.000Z"]);
    expect(res.trades.map((t) => tradingDayKey(t.date as string, VN, CT_SESSION))).toEqual([
      "2026-10-14",
      "2026-10-14",
    ]);
    expect(res.zonelessSample).toBe("2026-10-15T14:50:00.000Z");
  });

  it("follows daylight saving", () => {
    const rows = [`1,MNQ,Long,1,11/01/2026 00:30:00,5,0`, `2,MNQ,Long,1,11/01/2026 03:00:00,5,0`];
    const res = parse([NT_HEADER, ...rows].join("\n"), { sourceTimeZone: "America/Chicago" });
    expect(res.trades.map((t) => t.date)).toEqual(["2026-11-01T05:30:00.000Z", "2026-11-01T09:00:00.000Z"]);
  });

  it("leaves explicit offsets and UTC columns alone", () => {
    const res = parse("Close Time UTC,Symbol,Net PnL\n2026-10-15 10:00:00,ES,5\n2026-10-15T10:00:00+02:00,ES,6", {
      adapter: "generic",
      sourceTimeZone: VN,
    });
    expect(res.trades.map((t) => t.date)).toEqual(["2026-10-15T10:00:00.000Z", "2026-10-15T08:00:00.000Z"]);
    const zoned = parse("Date,Symbol,Net PnL\n2026-10-15T10:00:00Z,ES,5", { sourceTimeZone: VN });
    expect(zoned.trades[0].date).toBe("2026-10-15T10:00:00.000Z");
    expect(zoned.zonelessSample).toBeUndefined();
  });

  it("keeps the same IDs whatever zone is chosen", () => {
    const nt = [NT_HEADER, "1,MNQ,Long,1,10/15/2026 09:30:00,5,0"].join("\n");
    const generic = "Date,Symbol,Net PnL\n2026-10-15 09:30:00,ES,5";
    const tvNoIds = "symbol,qty,buyPrice,sellPrice,pnl,soldTimestamp\nMNQZ6,1,1,2,5,10/15/2026 09:30:00";
    for (const file of [nt, generic, tvNoIds]) {
      expect(ids(parse(file, { sourceTimeZone: VN }))).toEqual(ids(parse(file, { sourceTimeZone: "UTC" })));
    }
  });
});

describe("NinjaTrader trade numbers", () => {
  it("imports two reports that both start at 1, and the same report once", () => {
    const day1 = [NT_HEADER, "1,MNQ,Long,1,10/15/2026 09:30:00,-50,0"].join("\n");
    const day2 = [NT_HEADER, "1,MNQ,Long,1,10/16/2026 09:30:00,-50,0"].join("\n");
    expect(ids(parse(day1))).not.toEqual(ids(parse(day2)));
    expect(ids(parse(day1))).toEqual(ids(parse(day1)));
  });
});
