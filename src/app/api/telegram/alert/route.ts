import { NextRequest, NextResponse } from "next/server";
import { sendAlerts } from "@/lib/telegram/alerts";
import { check, LINK_COLUMNS, listAccounts, type Link } from "@/lib/telegram/data";
import { adminDb, errorResponse, readJsonBody, telegramEnv, userIdFromRequest } from "@/lib/telegram/server";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (!telegramEnv()) return errorResponse("NOT_CONFIGURED", 503);
  try {
    const userId = await userIdFromRequest(req);
    if (!userId) return errorResponse("UNAUTHORIZED", 401);
    const body = await readJsonBody(req, 1024);
    if (!body) return errorResponse("BAD_REQUEST", 400);
    const account = (await listAccounts(userId)).find((a) => a.id === body.accountId);
    if (!account) return errorResponse("BAD_REQUEST", 400);
    const link = check(
      await adminDb().from("telegram_links").select(LINK_COLUMNS).eq("user_id", userId).maybeSingle(),
    ) as Link | null;
    if (link?.linked_at && link.chat_id) await sendAlerts(link, account);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.warn("[telegram] alert failed:", err instanceof Error ? err.name : typeof err);
    return errorResponse("UNAVAILABLE", 502);
  }
}
