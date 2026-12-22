import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/telegram/cron/route";

const get = (authorization?: string) =>
  GET(new NextRequest("http://localhost/api/telegram/cron", { headers: authorization ? { authorization } : {} }));

afterEach(() => vi.unstubAllEnvs());

describe("telegram cron auth", () => {
  it("is 503 without CRON_SECRET", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await get("Bearer anything")).status).toBe(503);
  });

  it("is 401 for a missing or wrong bearer token", async () => {
    vi.stubEnv("CRON_SECRET", "test-secret");
    for (const header of [undefined, "test-secret", "Bearer wrong"]) expect((await get(header)).status).toBe(401);
  });
});
