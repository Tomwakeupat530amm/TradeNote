/** AI Coach stays reachable: analytics openers. */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

describe("AI Coach entry points", () => {
  it("analytics has two enabled openers", () => {
    const openers = readFileSync("src/app/[locale]/analytics/page.tsx", "utf8").split("onClick={() => setIsAICoachOpen(true)}");
    expect(openers.length).toBe(3);
    for (const chunk of openers.slice(1)) expect(chunk.slice(0, chunk.indexOf(">"))).not.toContain("disabled");
  });
});
