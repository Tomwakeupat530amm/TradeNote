import { describe, it, expect } from "vitest";
import { parseCsvImport } from "@/lib/csvImport";

const NT_HEADER = "Trade number,Instrument,Market pos.,Qty,Exit time,Profit,Commission";
const ids = (csv: string) => parseCsvImport(csv, { accountId: "a" }).trades.map((t) => t.externalId);

describe("NinjaTrader trade numbers", () => {
  it("imports two reports that both start at 1, and the same report once", () => {
    const day1 = [NT_HEADER, "1,MNQ,Long,1,10/15/2026 09:30:00,-50,0"].join("\n");
    const day2 = [NT_HEADER, "1,MNQ,Long,1,10/16/2026 09:30:00,-50,0"].join("\n");
    expect(ids(day1)).not.toEqual(ids(day2));
    expect(ids(day1)).toEqual(ids(day1));
  });
});
