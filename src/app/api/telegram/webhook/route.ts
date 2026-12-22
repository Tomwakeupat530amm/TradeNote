import { NextRequest, NextResponse } from "next/server";
import { handleUpdate, type TelegramUpdate } from "@/lib/telegram/bot";
import { errorResponse, readJsonBody, secretMatches, telegramEnv } from "@/lib/telegram/server";

export const runtime = "nodejs";

const MAX_BODY_BYTES = 64 * 1024;
const done = () => NextResponse.json({ ok: true });

export async function POST(req: NextRequest) {
  const env = telegramEnv();
  if (!env) return errorResponse("NOT_CONFIGURED", 503);
  // Before the body is read or the DB touched.
  if (!secretMatches(req.headers.get("x-telegram-bot-api-secret-token"), env.token)) return errorResponse("UNAUTHORIZED", 401);
  try {
    const update = await readJsonBody(req, MAX_BODY_BYTES);
    if (update) await handleUpdate(update as TelegramUpdate);
    return done();
  } catch (err) {
    // Name only: never tokens, message text or amounts.
    console.error("[telegram] webhook failed:", err instanceof Error ? err.name : typeof err);
    const retryable = !(err && typeof err === "object" && (err as { retryable?: boolean }).retryable === false);
    return retryable ? errorResponse("UNAVAILABLE", 500) : done();
  }
}
