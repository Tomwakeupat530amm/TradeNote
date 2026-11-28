import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/ai-coach/route";

const getUser = vi.fn();
const rpc = vi.fn();
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getUser }, rpc }),
}));
const upstream = vi.fn();

const CONFIRMED = "2026-01-01T00:00:00Z";
const request = () =>
  new NextRequest("http://localhost/api/ai-coach", {
    method: "POST",
    headers: { authorization: "Bearer jwt" },
    body: JSON.stringify({
      totalTrades: 1, totalPnL: 1, winRate: 100, winsCount: 1, lossesCount: 0, averageR: 1,
      sessionBreakdown: {}, mistakeCosts: {}, revengeStreakLoss: 0, revengeStreakCount: 0,
      setupPerformance: {}, assetPerformance: {}, locale: "en",
    }),
  });
const signedInAs = (email: string | undefined, email_confirmed_at: string | undefined = CONFIRMED) =>
  getUser.mockResolvedValue({ data: { user: { email, email_confirmed_at } }, error: null });

describe("POST /api/ai-coach email allowlist", () => {
  const logs: unknown[][] = [];

  beforeEach(() => {
    vi.resetAllMocks();
    logs.length = 0;
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => void logs.push(args));
    }
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://supabase.test");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
    vi.stubEnv("OPENROUTER_API_KEY", "key");
    vi.stubGlobal("fetch", upstream);
    rpc.mockResolvedValue({ data: [{ allowed: true }], error: null });
    upstream.mockResolvedValue(Response.json({ choices: [{ message: { content: "{}" } }] }));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function expectForbidden() {
    const req = request();
    const res = await POST(req);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "FORBIDDEN" });
    expect(req.bodyUsed).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
    expect(JSON.stringify(logs)).not.toContain("@");
  }

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["only separators", " , ,"],
  ])("fails closed when the list is %s", async (_name, list) => {
    vi.stubEnv("AI_COACH_ALLOWED_EMAILS", list);
    signedInAs("you@example.com");
    await expectForbidden();
  });

  it.each([
    ["email outside the list", "other@example.com", CONFIRMED],
    ["substring of a listed email", "ou@example.com", CONFIRMED],
    ["no email", undefined, CONFIRMED],
    ["empty email with an empty list entry", "", CONFIRMED],
    ["unconfirmed email", "you@example.com", ""],
  ])("rejects: %s", async (_name, email, confirmedAt) => {
    vi.stubEnv("AI_COACH_ALLOWED_EMAILS", "you@example.com,");
    signedInAs(email, confirmedAt);
    await expectForbidden();
  });

  it("rejects a user without email_confirmed_at", async () => {
    vi.stubEnv("AI_COACH_ALLOWED_EMAILS", "you@example.com");
    getUser.mockResolvedValue({ data: { user: { email: "you@example.com" } }, error: null });
    await expectForbidden();
  });

  it("allows a listed, confirmed email regardless of case and spaces", async () => {
    vi.stubEnv("AI_COACH_ALLOWED_EMAILS", " friend@example.com , You@Example.COM ");
    signedInAs("yOU@example.com");
    const res = await POST(request());
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(upstream).toHaveBeenCalledTimes(1);
  });
});
