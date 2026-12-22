import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const db = vi.hoisted(() => ({ read: { data: null as unknown, error: null as unknown, status: 200 } }));

// Only the public key can verify the user here, as when the service key is wrong.
vi.mock("@supabase/supabase-js", () => ({
  createClient: (_url: string, key: string) => ({
    auth: {
      getUser: async () =>
        key === "anon" ? { data: { user: { id: "u1" } }, error: null } : { data: { user: null }, error: {} },
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => db.read }) }) }),
  }),
}));

import { GET } from "@/app/api/telegram/connect/route";

const get = () => GET(new NextRequest("http://x/api/telegram/connect", { headers: { authorization: "Bearer jwt" } }));
const telegram = vi.fn(async () => Response.json({ result: { username: "bot" } }));
const failed = (status: number, error: object) => ({ data: null, error, status });

beforeEach(() => {
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "token");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://db");
  vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "app.example");
  vi.stubGlobal("fetch", telegram);
  vi.spyOn(console, "error").mockImplementation(() => {});
  db.read = { data: null, error: null, status: 200 };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  telegram.mockClear();
});

describe("GET /api/telegram/connect", () => {
  it("reports linked without calling Telegram", async () => {
    db.read = { data: { account_id: "a1", linked_at: "2026-01-01" }, error: null, status: 200 };
    expect(await (await get()).json()).toEqual({ linked: true, accountId: "a1" });
    expect(telegram).not.toHaveBeenCalled();
  });

  it("reports not linked", async () => {
    expect(await (await get()).json()).toEqual({ linked: false, accountId: null });
  });

  it.each([
    ["service_key", failed(401, { message: "Invalid API key" })],
    ["service_key", failed(403, { code: "42501", message: "permission denied for table telegram_links" })],
    ["table", failed(404, { code: "PGRST205", message: "Could not find the table" })],
    ["table", failed(404, { code: "42P01", message: "relation does not exist" })],
  ])("reports %s from the read error and logs only the code", async (problem, read) => {
    db.read = read;
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).problem).toBe(problem);
    expect(vi.mocked(console.error).mock.calls).toEqual([["[telegram] setup:", problem]]);
  });

  it("reports bot_token when Telegram rejects getMe", async () => {
    telegram.mockResolvedValueOnce(new Response("", { status: 401 }));
    expect((await (await get()).json()).problem).toBe("bot_token");
  });

  it("does not blame the token when Telegram is down", async () => {
    telegram.mockResolvedValueOnce(new Response("", { status: 502 }));
    expect(await (await get()).json()).toEqual({ linked: false, accountId: null });
  });

  it("answers 503 when not configured", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    expect((await get()).status).toBe(503);
  });
});
