// Ported from the removed runner (F1/D-1): one winRate formula, no invented 500 risk fallback.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const files = (fs.readdirSync("src", { recursive: true }) as string[])
  .map((f) => path.join("src", f))
  .filter((f) => /\.tsx?$/.test(f) && !f.includes("__tests__"));
const read = (f: string) => fs.readFileSync(f, "utf8");

describe("money formulas", () => {
  it("exactly one exported winRate, in src/lib/stats.ts", () => {
    expect(files.filter((f) => /export\s+(function|const|let)\s+winRate\b/.test(read(f)))).toEqual([path.join("src", "lib", "stats.ts")]);
  });

  it("no `|| 500` / `?? 500` fallback in code that handles risk", () => {
    const hits = files.flatMap((f) =>
      read(f).split("\n").filter((l) => /risk/i.test(l) && /(\|\||\?\?)\s*["']?500\b/.test(l)).map((l) => `${f}: ${l.trim()}`),
    );
    expect(files.length).toBeGreaterThan(50);
    expect(hits).toEqual([]);
  });
});
