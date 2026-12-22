import { describe, it, expect } from "vitest";
import {
  parseCsv,
  detectDelimiter,
  escapeCsvCell,
  exportTradesToCsv,
  detectCsvAdapter,
  detectImportAccountMismatch,
  inferGenericMapping,
  parseDateInTimeZone,
  parseCsvImport,
} from "@/lib/csvImport";
import type { Trade } from "@/store/useTradeStore";

describe("csvParser (RFC-4180 + export safety)", () => {
  it("strips UTF-8 BOM and parses quoted commas, escaped quotes, and multiline notes", () => {
    const csv =
      '\uFEFFDate,Asset,PnL,Notes\r\n' +
      '2026-10-10T14:00:00Z,MNQ,250.5,"Breakout, ""clean"" entry\nHeld to TP"\r\n' +
      '2026-10-11T15:00:00Z,ES,-120,"Stopped out, news spike"\r\n';

    const parsed = parseCsv(csv);
    expect(parsed.delimiter).toBe(",");
    expect(parsed.headers).toEqual(["Date", "Asset", "PnL", "Notes"]);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0].Notes).toBe('Breakout, "clean" entry\nHeld to TP');
    expect(parsed.rows[1].PnL).toBe("-120");
    expect(parsed.rows[1].Notes).toBe("Stopped out, news spike");
  });

  it("auto-detects European semicolon (;) and tab (\\t) delimiters", () => {
    const euCsv = "Date;Asset;Net PnL;Fee\n2026-10-10;EURUSD;125,50;3,50\n2026-10-11;XAUUSD;-80,25;4,00";
    expect(detectDelimiter(euCsv)).toBe(";");
    const parsedEu = parseCsv(euCsv);
    expect(parsedEu.delimiter).toBe(";");
    expect(parsedEu.rows[0]["Net PnL"]).toBe("125,50");

    const tsv = "Position\tTime\tType\tVolume\tSymbol\tTime\tCommission\tSwap\tProfit\n101\t2026.10.10 09:00:00\tbuy\t0.5\tXAUUSD\t2026.10.10 10:00:00\t-3.50\t-1.20\t200.00";
    expect(detectDelimiter(tsv)).toBe("\t");
    const parsedTsv = parseCsv(tsv);
    expect(parsedTsv.headers).toEqual([
      "Position",
      "Time",
      "Type",
      "Volume",
      "Symbol",
      "Time.1",
      "Commission",
      "Swap",
      "Profit",
    ]);
  });

  it("exports UTF-8 BOM CSV with formula-injection protection while preserving negative numbers", () => {
    expect(escapeCsvCell(-150)).toBe("-150");
    expect(escapeCsvCell("-150.25")).toBe("-150.25");
    expect(escapeCsvCell("=SUM(A1:A5)")).toBe("'=SUM(A1:A5)");
    expect(escapeCsvCell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(escapeCsvCell("@HYPERLINK")).toBe("'@HYPERLINK");
    expect(escapeCsvCell("-1+1")).toBe("'-1+1");

    const sampleTrades: Trade[] = [
      {
        id: "t-1",
        accountId: "acc-1",
        asset: "BTC-PERP",
        lotSize: 0.25,
        pnl: -150,
        result: "Loss",
        setup: "Breakout",
        confluences: [],
        emotion: "Calm",
        mistake: "None",
        notes: "=IMPORTXML(bad), note",
        date: "2026-10-10T14:00:00.000Z",
        riskAmount: 100,
        rMultiple: -1.5,
        riskIsEstimated: false,
        session: "New York",
        side: "Short",
        grossPnl: -140,
        fee: 8,
        funding: -2,
        externalId: "vest:abc123",
      },
    ];

    const out = exportTradesToCsv(sampleTrades);
    expect(out.startsWith("\uFEFF")).toBe(true);
    expect(out).toContain(",-140,8,-2,-150,Loss,100,-1.5,");
    expect(out).toContain('"\'=IMPORTXML(bad), note"');

    // Re-importing exported CSV via generic adapter works cleanly
    const reimported = parseCsvImport(out, { accountId: "acc-1", adapter: "generic" });
    expect(reimported.trades).toHaveLength(1);
    expect(reimported.trades[0].pnl).toBe(-150);
    expect(reimported.trades[0].grossPnl).toBe(-140);
    expect(reimported.trades[0].fee).toBe(8);
    expect(reimported.trades[0].funding).toBe(-2);
    expect(reimported.trades[0].riskAmount).toBe(100);
    expect(reimported.trades[0].side).toBe("Short");
  });
});

describe("multi-firm CSV adapters", () => {
  it("auto-detects and parses TopstepX / ProjectX CSV with default null (Unrated) risk", () => {
    const csv = [
      "Id,ContractName,EnteredAt,ExitedAt,EntryPrice,ExitPrice,Fees,PnL,Size,Type,TradeDay,Commissions",
      "9001,MNQZ26,10/14/2026 09:30:00 -05:00,10/14/2026 09:45:00 -05:00,20100,20150,1.24,100.00,1,Long,10/14/2026,0.50",
      "9002,MNQZ26,10/14/2026 10:00:00 -05:00,10/14/2026 10:10:00 -05:00,20150,20175,1.24,-50.00,1,Short,10/14/2026,0.50",
    ].join("\n");

    const res = parseCsvImport(csv, { accountId: "acc-topstep" });
    expect(res.detectedAdapter).toBe("topstepx");
    expect(res.adapter).toBe("topstepx");
    expect(res.trades).toHaveLength(2);

    expect(res.trades[0]).toMatchObject({
      accountId: "acc-topstep",
      asset: "MNQZ26",
      side: "Long",
      lotSize: 1,
      grossPnl: 100,
      fee: 1.74,
      funding: 0,
      pnl: 98.26,
      result: "Win",
      riskAmount: null,
      externalId: "topstepx:9001",
    });
    expect(res.trades[1]).toMatchObject({
      side: "Short",
      grossPnl: -50,
      fee: 1.74,
      pnl: -51.74,
      result: "Loss",
      riskAmount: null,
      externalId: "topstepx:9002",
    });
    expect(res.totals).toEqual({
      grossPnl: 50,
      fee: 3.48,
      funding: 0,
      netPnl: 46.52,
    });
  });

  it("auto-detects and parses Tradovate Performance CSV (accounting negatives + Long/Short from timestamps)", () => {
    const csv = [
      "symbol,_priceFormat,_priceFormatType,_tickSize,buyFillId,sellFillId,qty,buyPrice,sellPrice,pnl,boughtTimestamp,soldTimestamp,duration",
      "MNQZ6,-2,0,0.25,111,222,2,20000,20025,$100.00,10/15/2026 13:30:00,10/15/2026 13:35:00,5m",
      "NQZ6,-2,0,0.25,333,444,1,20100,20090,$(200.00),10/15/2026 14:10:00,10/15/2026 14:00:00,10m",
    ].join("\n");

    const res = parseCsvImport(csv, { accountId: "acc-tv" });
    expect(res.detectedAdapter).toBe("tradovate");
    expect(res.trades).toHaveLength(2);

    // Bought before sold -> Long, exit = soldTimestamp
    expect(res.trades[0]).toMatchObject({
      asset: "MNQZ6",
      side: "Long",
      lotSize: 2,
      pnl: 100,
      result: "Win",
      riskAmount: null,
      externalId: "tradovate:111-222",
      date: "2026-10-15T13:35:00.000Z",
    });
    // Sold before bought -> Short, exit = boughtTimestamp, $(200.00) -> -200
    expect(res.trades[1]).toMatchObject({
      asset: "NQZ6",
      side: "Short",
      lotSize: 1,
      pnl: -200,
      result: "Loss",
      externalId: "tradovate:333-444",
      date: "2026-10-15T14:10:00.000Z",
    });
  });

  it("auto-detects and parses Bulenox / Rithmic / NinjaTrader CSV", () => {
    const csv = [
      "Trade number,Instrument,Account,Strategy,Market pos.,Qty,Entry price,Exit price,Entry time,Exit time,Profit,Commission",
      "1,MNQ 12-26,Sim101,ORB,Long,3,20000,20020,$115.50,$4.50,115.50,4.50",
    ].join("\n");
    // Real NinjaTrader has 12 columns matching header count:
    const ntCsv = [
      "Trade number,Instrument,Account,Strategy,Market pos.,Qty,Entry price,Exit price,Entry time,Exit time,Profit,Commission",
      "1,MNQ 12-26,Bulenox50K,ORB,Long,3,20000,20020,10/15/2026 09:30:00,10/15/2026 09:42:00,$115.50,$4.50",
      "2,MES 12-26,Bulenox50K,VWAP,Short,2,5800,5810,10/15/2026 10:00:00,10/15/2026 10:15:00,($103.00),$3.00",
    ].join("\n");
    expect(csv.length).toBeGreaterThan(0);

    const res = parseCsvImport(ntCsv, { accountId: "acc-bulenox" });
    expect(res.detectedAdapter).toBe("rithmic");
    expect(res.trades).toHaveLength(2);
    expect(res.trades[0]).toMatchObject({
      asset: "MNQ 12-26",
      side: "Long",
      lotSize: 3,
      pnl: 115.5,
      fee: 4.5,
      grossPnl: 120,
      externalId: expect.stringMatching(/^rithmic:[0-9a-f]{16}$/),
    });
    expect(res.trades[1]).toMatchObject({
      asset: "MES 12-26",
      side: "Short",
      lotSize: 2,
      pnl: -103,
      fee: 3,
      grossPnl: -100,
      externalId: expect.stringMatching(/^rithmic:[0-9a-f]{16}$/),
    });
  });

  it("auto-detects and parses MetaTrader 4/5 TSV/CSV, skips balance rows, and computes Net = Gross - Fee + Swap", () => {
    const tsv = [
      "Position\tTime\tType\tVolume\tSymbol\tPrice\tTime\tPrice\tCommission\tSwap\tProfit\tComment",
      "5001\t2026.10.12 08:00:00\tbalance\t0\t\t0\t2026.10.12 08:00:00\t0\t0\t0\t50000\tDeposit",
      "5002\t2026.10.12 09:00:00\tbuy\t1.00\tXAUUSD\t2650.00\t2026.10.12 11:30:00\t2655.00\t-7.00\t-2.50\t500.00\tLondon breakout",
      "5003\t2026.10.13 13:00:00\tsell\t0.50\tEURUSD\t1.0950\t2026.10.13 15:00:00\t1.0970\t-3.50\t1.20\t-100.00\t",
    ].join("\n");

    const res = parseCsvImport(tsv, { accountId: "acc-ftmo" });
    expect(res.detectedAdapter).toBe("mt5");
    expect(res.skippedRows).toBe(1); // balance row skipped
    expect(res.trades).toHaveLength(2);

    expect(res.trades[0]).toMatchObject({
      asset: "XAUUSD",
      side: "Long",
      lotSize: 1,
      grossPnl: 500,
      fee: 7,
      funding: -2.5,
      pnl: 490.5,
      result: "Win",
      date: "2026-10-12T11:30:00.000Z",
      notes: "London breakout",
      externalId: "mt5:5002",
    });
    expect(res.trades[1]).toMatchObject({
      asset: "EURUSD",
      side: "Short",
      lotSize: 0.5,
      grossPnl: -100,
      fee: 3.5,
      funding: 1.2,
      pnl: -102.3,
      result: "Loss",
      externalId: "mt5:5003",
    });
  });

  it("auto-detects Vest raw fills, pairs FIFO across scale-ins, partial closes, flips, and reports unclosed fills", () => {
    const vestCsv = [
      "fillId,symbol,side,qty,price,fee,funding,timestamp",
      // Open Long 1 BTC @ 60000, fee 10, funding -2
      "f1,BTC-PERP,BUY,1,60000,10,-2,2026-10-10T01:00:00Z",
      // Add Long 1 BTC @ 62000, fee 10, funding 0
      "f2,BTC-PERP,BUY,1,62000,10,0,2026-10-10T02:00:00Z",
      // Standalone funding payment while open (-3)
      "f_fund,BTC-PERP,,0,0,0,-3,2026-10-10T03:00:00Z",
      // Partial close Sell 1.5 BTC @ 64000, fee 15, funding 0:
      //   FIFO matches 1.0 from f1 (gross +4000, openFee 10, openFunding -5)
      //   + 0.5 from f2 (gross +1000, openFee 5, openFunding 0)
      //   + closeFee 15 -> totalGross 5000, totalFee 30, totalFunding -5, Net = 4965!
      "f3,BTC-PERP,SELL,1.5,64000,15,0,2026-10-10T04:00:00Z",
      // Flip close: Sell 1.0 BTC @ 63000, fee 10, funding 0:
      //   Closes remaining 0.5 of f2 (gross +500, openFee 5, closeFee 5 -> totalFee 10, Net = 490)
      //   Opens Short 0.5 BTC @ 63000 (fee 5) -> left open!
      "f4,BTC-PERP,SELL,1.0,63000,10,0,2026-10-10T05:00:00Z",
      // Completely open ETH-PERP fill (never closed)
      "f5,ETH-PERP,BUY,2,2500,4,0,2026-10-10T06:00:00Z",
    ].join("\n");

    const res = parseCsvImport(vestCsv, { accountId: "acc-vest" });
    expect(res.detectedAdapter).toBe("vest_fills");
    expect(res.trades).toHaveLength(2);

    // First round-turn trade (1.5 BTC closed)
    expect(res.trades[0]).toMatchObject({
      asset: "BTC-PERP",
      side: "Long",
      lotSize: 1.5,
      grossPnl: 5000,
      fee: 30,
      funding: -5,
      pnl: 4965,
      result: "Win",
      riskAmount: null,
      date: "2026-10-10T04:00:00.000Z",
    });

    // Second round-turn trade (0.5 BTC closed on flip)
    expect(res.trades[1]).toMatchObject({
      asset: "BTC-PERP",
      side: "Long",
      lotSize: 0.5,
      grossPnl: 500,
      fee: 10,
      funding: 0,
      pnl: 490,
      result: "Win",
      date: "2026-10-10T05:00:00.000Z",
    });

    // Remaining open fills: 0.5 Short BTC-PERP + 2 Long ETH-PERP = 2 open lots across 2 symbols
    expect(res.openFillsCount).toBe(2);
    expect(res.openFillsSymbols).toEqual(["BTC-PERP", "ETH-PERP"]);

    // Deterministic externalId on re-import
    const reimport = parseCsvImport(vestCsv, { accountId: "acc-vest" });
    expect(reimport.trades.map((t) => t.externalId)).toEqual(res.trades.map((t) => t.externalId));
    expect(res.trades[0].externalId?.startsWith("vest:")).toBe(true);
  });

  it("supports Generic adapter with custom mapping, EU decimals, optional CSV Risk column, and deterministic duplicate fingerprints", () => {
    const csv = [
      "Trade Date;Ticker;Direction;Net;RiskUSD;Memo",
      "2026-10-10 14:00:00;XAUUSD;Buy;250,50;100,00;Good setup",
      "2026-10-10 14:00:00;XAUUSD;Buy;250,50;;Second identical scalp without Risk",
    ].join("\n");

    expect(detectCsvAdapter(["Trade Date", "Ticker", "Direction", "Net", "RiskUSD", "Memo"])).toBe("generic");

    const resDefault = parseCsvImport(csv, {
      accountId: "acc-gen",
      adapter: "generic",
      columnMapping: {
        date: "Trade Date",
        asset: "Ticker",
        side: "Direction",
        netPnl: "Net",
        riskAmount: "RiskUSD",
        notes: "Memo",
      },
    });

    expect(resDefault.trades).toHaveLength(2);
    expect(resDefault.trades[0].riskAmount).toBe(100);
    // Row 2 has no Risk in CSV and no fallbackRiskAmount -> stays null (Unrated!)
    expect(resDefault.trades[1].riskAmount).toBeNull();
    // Identical rows within the same CSV get distinct deterministic fingerprints
    expect(resDefault.trades[0].externalId).not.toBe(resDefault.trades[1].externalId);

    // Re-importing produces the EXACT same fingerprints for deduplication
    const resAgain = parseCsvImport(csv, {
      accountId: "acc-gen",
      adapter: "generic",
      columnMapping: {
        date: "Trade Date",
        asset: "Ticker",
        side: "Direction",
        netPnl: "Net",
        riskAmount: "RiskUSD",
        notes: "Memo",
      },
    });
    expect(resAgain.trades.map((t) => t.externalId)).toEqual(resDefault.trades.map((t) => t.externalId));

    // When user explicitly opts in with fallbackRiskAmount (checkbox checked), only missing-Risk rows receive it
    const resOptIn = parseCsvImport(csv, {
      accountId: "acc-gen",
      adapter: "generic",
      fallbackRiskAmount: 125,
      columnMapping: {
        date: "Trade Date",
        asset: "Ticker",
        side: "Direction",
        netPnl: "Net",
        riskAmount: "RiskUSD",
        notes: "Memo",
      },
    });
    expect(resOptIn.trades[0].riskAmount).toBe(100); // CSV Risk takes precedence
    expect(resOptIn.trades[1].riskAmount).toBe(125); // Opt-in fallback applies only when CSV Risk is blank
  });

  it("auto-detects and parses Better Vest closed-trades CSV with 6-decimal precision, display asset, clean notes, and trade_id dedup", () => {
    const header =
      "close_time_et,close_time_utc,open_time_et,vest_day,account,account_id,account_plan,symbol,display,side,qty,entry_price,exit_price,points,gross,fee,funding,net,risk_usd,risk_pts,planned_rr,r_multiple,held_seconds,exit_reason,tags,note,trade_id";

    expect(detectCsvAdapter(header.split(","))).toBe("better_vest");
    expect(
      detectCsvAdapter(["vest_day", "symbol", "side", "qty", "entry_price", "exit_price", "net", "trade_id"]),
    ).toBe("better_vest");
    // Raw fills headers still detect vest_fills
    expect(
      detectCsvAdapter(["fillId", "symbol", "side", "qty", "price", "fee", "funding", "timestamp"]),
    ).toBe("vest_fills");

    // 4 anonymized representative rows:
    // - Row 1: has funding, 6-decimal fee/net, 3-decimal risk_usd, exit_reason only
    // - Row 2: blank risk_usd -> stays null, IEEE-754 float noise in net, exit_reason + note + tags
    // - Row 3: empty display -> falls back to symbol, exit_reason + note, no tags
    // - Row 4: sub-cent values whose per-row round2 sum would drift from exact sum
    const csv = [
      header,
      '2026-12-16 12:18:46,2026-12-16T17:18:46.872Z,2026-12-16 11:59:24,2026-12-16,Eval 01,acct-001,"5K Eval | 10% Goal | 80/20 | Silver, Eval 01",NDX-USD-PERP,NAS100-PERP,long,0.5,26277.75,26265.75,-12,-6,0.656794,0.041131,-6.615663,6.125,12.25,9.63,-0.98,1162.5,Stop Loss,,,bv-trade-001',
      '2026-12-16 11:33:47,2026-12-16T16:33:47.889Z,2026-12-16 11:31:25,2026-12-16,Eval 01,acct-001,"5K Eval | 10% Goal | 80/20 | Silver, Eval 01",NDX-USD-PERP,NAS100-PERP,long,0.5,26128.25,26128.75,0.5,0.25,0.653214,0,-0.40321399999999996,,,,,142.67,Stop Loss,"NY, A+",Tight trail,bv-trade-002',
      '2026-12-16 11:20:31,2026-12-16T16:20:31.728Z,2026-12-16 11:15:10,2026-12-16,Eval 01,acct-001,"5K Eval | 10% Goal | 80/20 | Silver, Eval 01",ETH-USD-PERP,,short,1,3200,3180,20,20,0.654045,0,19.345955000000004,10.5,10.5,2.0,1.9,320.84,Take Profit,,Clean rejection,bv-trade-003',
      '2026-12-16 10:48:07,2026-12-16T15:48:07.453Z,2026-12-16 10:46:31,2026-12-16,Eval 01,acct-001,"5K Eval | 10% Goal | 80/20 | Silver, Eval 01",NDX-USD-PERP,NAS100-PERP,long,0.5,26232,26231.5,-0.5,-0.25,0.655794,0,-0.905794,,,,,96.32,Self-requested,,,bv-trade-004',
    ].join("\n");

    const res = parseCsvImport(csv, { accountId: "acc-bv" });
    expect(res.detectedAdapter).toBe("better_vest");
    expect(res.adapter).toBe("better_vest");
    expect(res.skippedRows).toBe(0);
    expect(res.trades).toHaveLength(4);

    expect(res.trades[0]).toMatchObject({
      accountId: "acc-bv",
      asset: "NAS100-PERP",
      side: "Long",
      lotSize: 0.5,
      grossPnl: -6,
      fee: 0.656794,
      funding: 0.041131,
      pnl: -6.615663,
      result: "Loss",
      riskAmount: 6.125,
      date: "2026-12-16T17:18:46.872Z",
      notes: "Stop Loss",
      externalId: "better_vest:bv-trade-001",
    });

    expect(res.trades[1]).toMatchObject({
      asset: "NAS100-PERP",
      side: "Long",
      grossPnl: 0.25,
      fee: 0.653214,
      funding: 0,
      pnl: -0.403214,
      result: "Loss",
      riskAmount: null, // blank risk_usd stays null (Unrated)
      notes: "Stop Loss — Tight trail [NY, A+]",
      externalId: "better_vest:bv-trade-002",
    });

    expect(res.trades[2]).toMatchObject({
      asset: "ETH-USD-PERP", // fell back to symbol when display was empty
      side: "Short",
      lotSize: 1,
      grossPnl: 20,
      fee: 0.654045,
      pnl: 19.345955,
      result: "Win",
      riskAmount: 10.5,
      notes: "Take Profit — Clean rejection",
      externalId: "better_vest:bv-trade-003",
    });

    expect(res.trades[3]).toMatchObject({
      asset: "NAS100-PERP",
      pnl: -0.905794,
      riskAmount: null,
      notes: "Self-requested",
      externalId: "better_vest:bv-trade-004",
    });

    // Exact 6-decimal sums (no cumulative cent drift)
    // gross: -6 + 0.25 + 20 - 0.25 = 14
    // fee: 0.656794 + 0.653214 + 0.654045 + 0.655794 = 2.619847
    // funding: 0.041131
    // net: -6.615663 - 0.403214 + 19.345955 - 0.905794 = 11.421284
    // (Compare with round2 sum: -6.62 - 0.40 + 19.35 - 0.91 = 11.42, exact is 11.421284)
    expect(res.totals).toEqual({
      grossPnl: 14,
      fee: 2.619847,
      funding: 0.041131,
      netPnl: 11.421284,
    });
    const sumPnl = Math.round(res.trades.reduce((s, t) => s + t.pnl, 0) * 1e6) / 1e6;
    expect(sumPnl).toBe(11.421284);

    // Re-importing produces identical trade_id-based externalIds for 100% deduplication
    const reimport = parseCsvImport(csv, { accountId: "acc-bv" });
    expect(reimport.trades.map((t) => t.externalId)).toEqual([
      "better_vest:bv-trade-001",
      "better_vest:bv-trade-002",
      "better_vest:bv-trade-003",
      "better_vest:bv-trade-004",
    ]);

    // Opt-in fallbackRiskAmount fills ONLY blank risk_usd rows
    const resOptIn = parseCsvImport(csv, { accountId: "acc-bv", fallbackRiskAmount: 15.25 });
    expect(resOptIn.trades[0].riskAmount).toBe(6.125);
    expect(resOptIn.trades[1].riskAmount).toBe(15.25);
    expect(resOptIn.trades[2].riskAmount).toBe(10.5);
    expect(resOptIn.trades[3].riskAmount).toBe(15.25);
  });

  it("parses close_time_et accurately in America/New_York (EST & EDT) when close_time_utc is blank", () => {
    const csv = [
      "close_time_et,close_time_utc,symbol,display,side,qty,gross,fee,funding,net,risk_usd,exit_reason,tags,note,trade_id",
      // Winter EST (UTC-5): 12:18:46 ET === 17:18:46Z (NEVER 12:18:46Z)
      "2026-12-16 12:18:46,,NDX-USD-PERP,NAS100-PERP,long,0.5,-6,0.5,0,-6.5,10,Stop Loss,,Winter EST,bv-est-1",
      // Summer EDT (UTC-4): 12:18:46 ET === 16:18:46Z
      "2026-07-15 12:18:46,,NDX-USD-PERP,NAS100-PERP,short,0.5,12,0.5,0,11.5,,Take Profit,scalp,,bv-edt-1",
      // Spring-forward DST transition day (2026-03-08 03:30:00 EDT === 07:30:00Z)
      "2026-03-08 03:30:00,,NDX-USD-PERP,NAS100-PERP,long,1,5,0.5,0,4.5,,,,Only note,bv-dst-1",
    ].join("\n");

    const res = parseCsvImport(csv, { accountId: "acc-bv" });
    expect(res.detectedAdapter).toBe("better_vest");
    expect(res.trades).toHaveLength(3);
    expect(res.trades[0].date).toBe("2026-12-16T17:18:46.000Z");
    expect(res.trades[1].date).toBe("2026-07-15T16:18:46.000Z");
    expect(res.trades[1].notes).toBe("Take Profit [scalp]");
    expect(res.trades[2].date).toBe("2026-03-08T07:30:00.000Z");
    expect(res.trades[2].notes).toBe("Only note");

    // Direct timezone parser safety checks
    expect(parseDateInTimeZone("2026-02-30 12:00:00", "America/New_York")).toBeNull();
    expect(parseDateInTimeZone("2026-12-16T17:18:46.872Z", "America/New_York")).toBe(
      "2026-12-16T17:18:46.872Z",
    );
  });

  it("infers generic column mapping cleanly for Better Vest and similar CSV headers", () => {
    const bvHeaders = [
      "close_time_et",
      "close_time_utc",
      "open_time_et",
      "vest_day",
      "symbol",
      "display",
      "side",
      "qty",
      "gross",
      "fee",
      "funding",
      "net",
      "risk_usd",
      "exit_reason",
      "tags",
      "note",
      "trade_id",
    ];
    const mapped = inferGenericMapping(bvHeaders);
    expect(mapped).toMatchObject({
      date: "close_time_utc",
      asset: "symbol",
      netPnl: "net",
      grossPnl: "gross",
      side: "side",
      lotSize: "qty",
      fee: "fee",
      funding: "funding",
      riskAmount: "risk_usd",
      notes: "note",
      externalId: "trade_id",
    });

    // When close_time_utc & symbol are absent, falls back to close_time_et & display
    const fallbackMapped = inferGenericMapping([
      "close_time_et",
      "display",
      "net",
      "Risk USD",
      "Note",
      "trade_id",
    ]);
    expect(fallbackMapped).toMatchObject({
      date: "close_time_et",
      asset: "display",
      riskAmount: "Risk USD",
      notes: "Note",
      externalId: "trade_id",
    });
  });

  it("extracts Better Vest accountHint across plan sizes and detects real mismatches without false positives", () => {
    const header =
      "close_time_et,close_time_utc,account,account_plan,symbol,display,side,qty,gross,fee,funding,net,trade_id";

    const makeCsv = (account: string, plan: string) =>
      [
        header,
        `2026-12-16 12:18:46,2026-12-16T17:18:46.872Z,${account},"${plan}",NDX-USD-PERP,NAS100-PERP,long,0.5,10,0.5,0,9.5,bv-h-1`,
      ].join("\n");

    const parsed5k = parseCsvImport(
      makeCsv("Eval 01", "5K Vest Capital Evaluation Fee | 10% Target | 80/20"),
      { accountId: "acc-1" },
    );
    expect(parsed5k.accountHint).toEqual({
      accountName: "Eval 01",
      accountPlan: "5K Vest Capital Evaluation Fee | 10% Target | 80/20",
      initialBalanceGuess: 5000,
      firmHint: "Vest",
    });

    // Handles standard prop plan sizes (10K..300K)
    for (const [label, expected] of [
      ["10K Vest Capital", 10000],
      ["25K Vest Funded", 25000],
      ["50K Vest Eval", 50000],
      ["100k Vest Pro", 100000],
      ["150K Vest", 150000],
      ["200K Vest", 200000],
      ["250K Vest", 250000],
      ["300K Vest", 300000],
    ] as const) {
      const res = parseCsvImport(makeCsv("Acct", label), { accountId: "acc-1" });
      expect(res.accountHint?.initialBalanceGuess).toBe(expected);
      expect(res.accountHint?.firmHint).toBe("Vest");
    }

    // Balance mismatch: 5K Vest CSV vs $50,000 generic account
    const balMismatch = detectImportAccountMismatch(parsed5k.accountHint, {
      name: "Account 01",
      type: "Evaluation",
      initialBalance: 50000,
    });
    expect(balMismatch).not.toBeNull();
    expect(balMismatch?.reasons).toEqual(["balance"]);
    expect(balMismatch?.detectedBalance).toBe(5000);
    expect(balMismatch?.accountBalance).toBe(50000);

    // Balance + firm mismatch: 5K Vest CSV vs Topstep 50K
    const bothMismatch = detectImportAccountMismatch(parsed5k.accountHint, {
      name: "Topstep 50K",
      type: "Evaluation",
      initialBalance: 50000,
    });
    expect(bothMismatch?.reasons).toEqual(["balance", "firm"]);
    expect(bothMismatch?.accountFirm).toBe("Topstep");

    // Firm-only mismatch: 50K Vest CSV vs competing prop firms at same $50,000 balance
    const parsed50k = parseCsvImport(makeCsv("Eval 50", "50K Vest Capital Evaluation"), { accountId: "acc-1" });
    for (const firmName of ["Topstep 50K", "Bulenox 50K", "Apex 50K", "FTMO 50K", "MyFundedFutures 50K", "Tradeify 50K", "FundedNext 50K"]) {
      const firmMismatch = detectImportAccountMismatch(parsed50k.accountHint, {
        name: firmName,
        type: "Evaluation",
        initialBalance: 50000,
      });
      expect(firmMismatch?.reasons, firmName).toEqual(["firm"]);
    }

    // Compatible / generic account names: ZERO false positives!
    expect(
      detectImportAccountMismatch(parsed5k.accountHint, {
        name: "Account 01",
        type: "Evaluation",
        initialBalance: 5000,
      }),
    ).toBeNull();
    expect(
      detectImportAccountMismatch(parsed5k.accountHint, {
        name: "Vest 5K Eval",
        type: "Evaluation",
        initialBalance: 5000,
      }),
    ).toBeNull();
    expect(
      detectImportAccountMismatch(undefined, {
        name: "Topstep 50K",
        type: "Evaluation",
        initialBalance: 50000,
      }),
    ).toBeNull();
  });
});
