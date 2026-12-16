import type { Trade } from "@/store/useTradeStore";

export type CsvDelimiter = "," | ";" | "\t";

export interface ParsedCsvResult {
  headers: string[];
  rows: Record<string, string>[];
  rawRows: string[][];
  delimiter: CsvDelimiter;
}

const UTF8_BOM = "\uFEFF";

export function stripBom(text: string): string {
  return text.startsWith(UTF8_BOM) ? text.slice(1) : text;
}

/**
 * Counts occurrences of each candidate delimiter outside quoted strings on the first N non-empty lines,
 * picking the most consistent delimiter (defaults to ',').
 */
export function detectDelimiter(rawText: string): CsvDelimiter {
  const text = stripBom(rawText);
  const candidates: CsvDelimiter[] = [",", ";", "\t"];
  const lines: string[] = [];

  let inQuotes = false;
  let current = "";
  for (let i = 0; i < text.length && lines.length < 10; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        current += '""';
        i += 1;
      } else {
        inQuotes = !inQuotes;
        current += ch;
      }
      continue;
    }
    if (!inQuotes && (ch === "\n" || ch === "\r")) {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      if (current.trim().length > 0) lines.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0 && lines.length < 10) lines.push(current);
  if (lines.length === 0) return ",";

  const countOutsideQuotes = (line: string, delim: string): number => {
    let quoted = false;
    let count = 0;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (quoted && line[i + 1] === '"') {
          i += 1;
        } else {
          quoted = !quoted;
        }
      } else if (!quoted && ch === delim) {
        count += 1;
      }
    }
    return count;
  };

  let bestDelim: CsvDelimiter = ",";
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = lines.map((line) => countOutsideQuotes(line, delim));
    const headerCount = counts[0];
    if (headerCount === 0) continue;
    const consistentRows = counts.filter((c) => c === headerCount).length;
    // Prefer higher consistency across lines, then higher column count on the header line.
    const score = consistentRows * 1000 + headerCount;
    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }

  return bestDelim;
}

/**
 * Full RFC-4180 CSV/TSV parser supporting UTF-8 BOM, auto delimiter (',' | ';' | '\t'),
 * escaped double quotes (""), and delimiters/newlines embedded inside quoted fields.
 */
export function parseCsv(rawText: string, explicitDelimiter?: CsvDelimiter): ParsedCsvResult {
  const text = stripBom(rawText);
  const delimiter = explicitDelimiter ?? detectDelimiter(text);
  const records: string[][] = [];

  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldStarted = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
      continue;
    }

    if (ch === delimiter) {
      row.push(field);
      field = "";
      fieldStarted = false;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      field = "";
      fieldStarted = false;
      if (row.some((cell) => cell.trim() !== "")) {
        records.push(row);
      }
      row = [];
      continue;
    }

    field += ch;
    fieldStarted = true;
  }

  // Flush final record if non-empty
  if (field !== "" || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== "")) {
      records.push(row);
    }
  }

  if (records.length === 0) {
    return { headers: [], rows: [], rawRows: [], delimiter };
  }

  // Deduplicate identical column headers (e.g. MT5 "Time", ..., "Time" -> "Time", "Time.1")
  const rawHeaders = records[0].map((h) => h.trim());
  const seenCounts = new Map<string, number>();
  const headers = rawHeaders.map((h) => {
    const count = seenCounts.get(h) ?? 0;
    seenCounts.set(h, count + 1);
    return count === 0 ? h : `${h}.${count}`;
  });

  const rawRows = records.slice(1);
  const rows = rawRows.map((cells) => {
    const obj: Record<string, string> = {};
    for (let i = 0; i < headers.length; i++) {
      const key = headers[i];
      if (!key) continue;
      obj[key] = (cells[i] ?? "").trim();
    }
    return obj;
  });

  return { headers, rows, rawRows, delimiter };
}

const FINITE_NUMBER_TEXT_RE = /^[+-]?\d+(\.\d+)?$/;
const FORMULA_PREFIX_RE = /^[=+@\t\r]/;

/**
 * Escapes a CSV cell safely against spreadsheet formula injection while preserving
 * legitimate negative numbers (e.g. -150, -12.5).
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }

  let text = String(value);
  const isNegativeFormula = text.startsWith("-") && !FINITE_NUMBER_TEXT_RE.test(text);
  if (FORMULA_PREFIX_RE.test(text) || isNegativeFormula) {
    text = `'${text}`;
  }

  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export const EXPORT_CSV_HEADERS = [
  "Date",
  "Asset",
  "Side",
  "Lot Size",
  "Gross PnL",
  "Fee",
  "Funding",
  "Net PnL",
  "Result",
  "Risk ($)",
  "R-Multiple",
  "Setup",
  "Session",
  "Emotion",
  "Mistake",
  "Notes",
  "External ID",
] as const;

/**
 * Exports trades to an Excel-friendly UTF-8 BOM CSV string with formula-injection protection.
 */
export function exportTradesToCsv(trades: readonly Trade[]): string {
  const lines: string[] = [EXPORT_CSV_HEADERS.map(escapeCsvCell).join(",")];
  for (const t of trades) {
    const row = [
      t.date,
      t.asset,
      t.side ?? "",
      t.lotSize,
      t.grossPnl ?? "",
      t.fee ?? 0,
      t.funding ?? 0,
      t.pnl,
      t.result,
      t.riskAmount ?? "",
      t.rMultiple ?? "",
      t.setup,
      t.session ?? "",
      t.emotion,
      t.mistake,
      t.notes,
      t.externalId ?? "",
    ];
    lines.push(row.map(escapeCsvCell).join(","));
  }
  return `${UTF8_BOM}${lines.join("\r\n")}`;
}
