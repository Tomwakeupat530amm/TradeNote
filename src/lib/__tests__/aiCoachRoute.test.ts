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
const request = (overrides: Record<string, unknown> = {}) =>
  new NextRequest("http://localhost/api/ai-coach", {
    method: "POST",
    headers: { authorization: "Bearer jwt" },
    body: JSON.stringify({
      totalTrades: 1,
      totalPnL: 1.25,
      winRate: 100,
      winsCount: 1,
      lossesCount: 0,
      averageR: 1,
      sessionBreakdown: {},
      mistakeCosts: {},
      revengeStreakLoss: 0,
      revengeStreakCount: 0,
      setupPerformance: {},
      assetPerformance: {},
      locale: "en",
      ...overrides,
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
    vi.stubEnv("GEMINI_API_KEY", "");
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

describe("POST /api/ai-coach native Gemini provider + OpenRouter fallback", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://supabase.test");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
    vi.stubEnv("AI_COACH_ALLOWED_EMAILS", "trader@example.com");
    vi.stubEnv("GEMINI_API_KEY", "gem-secret-test-key");
    vi.stubEnv("GEMINI_MODEL", "");
    vi.stubEnv("OPENROUTER_API_KEY", "");
    vi.stubGlobal("fetch", upstream);
    signedInAs("trader@example.com");
    rpc.mockResolvedValue({ data: [{ allowed: true }], error: null });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("calls native Gemini API with x-goog-api-key header (never in URL) and responseMimeType application/json", async () => {
    const analysisJson = JSON.stringify({
      big_leak: "Quick revenge lost $12.40 (1.24R).",
      real_edge: "ETH-USD-PERP Shorts earned +$28.53 at 100% WR.",
      what_if: "Cutting quick revenge raises buffer to $266.66.",
      action_rule: "Enforce 15-minute cooldown after any loss and max 4 trades/day.",
    });
    upstream.mockResolvedValueOnce(
      Response.json({
        modelVersion: "gemini-3.5-flash-lite",
        candidates: [{ content: { parts: [{ text: analysisJson }] } }],
      }),
    );

    const res = await POST(request());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.model).toBe("gemini-3.5-flash-lite");
    expect(body.analysis.big_leak).toContain("$12.40");
    expect(body.analysis.action_rule).toContain("15-minute cooldown");

    expect(upstream).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = upstream.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
    );
    expect(calledUrl).not.toContain("gem-secret-test-key");
    expect(calledUrl).not.toContain("key=");

    const headers = init.headers as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe("gem-secret-test-key");
    expect(headers["Content-Type"]).toBe("application/json");

    const sentBody = JSON.parse(String(init.body));
    expect(sentBody.generationConfig).toEqual({
      temperature: 0.25,
      responseMimeType: "application/json",
    });
    expect(sentBody.systemInstruction.parts[0].text).toContain("accountContext");
    expect(sentBody.contents[0].parts[0].text).toContain("<trading_data>");
  });

  it("waterfalls across verified Gemini models including GEMINI_MODEL override before succeeding", async () => {
    vi.stubEnv("GEMINI_MODEL", "gemini-custom-preview");
    upstream
      .mockResolvedValueOnce(new Response("overloaded", { status: 503 }))
      .mockResolvedValueOnce(new Response("rate limited", { status: 429 }))
      .mockResolvedValueOnce(
        Response.json({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      big_leak: "Leak",
                      real_edge: "Edge",
                      what_if: "What if",
                      action_rule: "Max 3 trades/day",
                    }),
                  },
                ],
              },
            },
          ],
        }),
      );

    const res = await POST(request());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.model).toBe("gemini-3-flash-preview");

    const urls = upstream.mock.calls.map((c) => String(c[0]));
    expect(urls).toEqual([
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-custom-preview:generateContent",
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent",
    ]);
  });

  it("falls back cleanly to OpenRouter when all Gemini candidates fail and OPENROUTER_API_KEY is set", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "or-fallback-key");
    upstream
      .mockResolvedValueOnce(new Response("err", { status: 503 }))
      .mockResolvedValueOnce(new Response("err", { status: 503 }))
      .mockResolvedValueOnce(new Response("err", { status: 503 }))
      .mockResolvedValueOnce(new Response("err", { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({
          model: "inclusionai/ling-3.0-flash-fin:free",
          choices: [
            {
              message: {
                content: JSON.stringify({
                  big_leak: "OpenRouter fallback leak",
                  real_edge: "OpenRouter fallback edge",
                  what_if: "OpenRouter fallback what-if",
                  action_rule: "Cap 3 trades/session",
                }),
              },
            },
          ],
        }),
      );

    const res = await POST(request());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.model).toBe("inclusionai/ling-3.0-flash-fin:free");
    expect(body.analysis.big_leak).toBe("OpenRouter fallback leak");

    expect(upstream).toHaveBeenCalledTimes(5);
    expect(String(upstream.mock.calls[4][0])).toBe("https://openrouter.ai/api/v1/chat/completions");
  });

  it("returns 503 AI_UNAVAILABLE when neither GEMINI_API_KEY nor OPENROUTER_API_KEY is configured", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    vi.stubEnv("OPENROUTER_API_KEY", "");

    const res = await POST(request());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "AI_UNAVAILABLE" });
    expect(upstream).not.toHaveBeenCalled();
  });

  it("returns 502 AI_UNAVAILABLE when all Gemini models fail and OpenRouter is unconfigured", async () => {
    upstream.mockResolvedValue(new Response("unavailable", { status: 503 }));

    const res = await POST(request());
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "AI_UNAVAILABLE" });
    expect(upstream).toHaveBeenCalledTimes(4);
  });

  it("fallback strings when model omits fields do not mention stale setup terminology (EN & VI)", async () => {
    upstream.mockResolvedValueOnce(
      Response.json({ candidates: [{ content: { parts: [{ text: "{}" }] } }] }),
    );
    const resEn = await POST(request({ locale: "en" }));
    const bodyEn = await resEn.json();
    expect(JSON.stringify(bodyEn.analysis).toLowerCase()).not.toContain("setup");

    upstream.mockResolvedValueOnce(
      Response.json({ candidates: [{ content: { parts: [{ text: "{}" }] } }] }),
    );
    const resVi = await POST(request({ locale: "vi" }));
    const bodyVi = await resVi.json();
    expect(JSON.stringify(bodyVi.analysis).toLowerCase()).not.toContain("setup");
  });
});
