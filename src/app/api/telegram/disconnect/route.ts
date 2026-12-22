import { NextRequest, NextResponse } from "next/server";
import { check } from "@/lib/telegram/data";
import { adminDb, errorResponse, telegramEnv, userIdFromRequest } from "@/lib/telegram/server";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (!telegramEnv()) return errorResponse("NOT_CONFIGURED", 503);
  try {
    const userId = await userIdFromRequest(req);
    if (!userId) return errorResponse("UNAUTHORIZED", 401);
    check(await adminDb().from("telegram_links").delete().eq("user_id", userId));
    return NextResponse.json({ ok: true });
  } catch {
    return errorResponse("UNAVAILABLE", 502);
  }
}
