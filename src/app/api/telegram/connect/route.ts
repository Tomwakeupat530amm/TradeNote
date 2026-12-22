import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { check, listAccounts } from "@/lib/telegram/data";
import {
  adminDb, errorResponse, readJsonBody, sha256Hex, telegramApi, telegramEnv, userIdFromRequest, webhookSecret,
} from "@/lib/telegram/server";
import { toBotLocale } from "@/lib/telegram/text";

export const runtime = "nodejs";

const CODE_TTL_MS = 10 * 60 * 1000;

/** Status for the Settings card. Any error means "do not show the card". */
export async function GET(req: NextRequest) {
  if (!telegramEnv()) return errorResponse("NOT_CONFIGURED", 503);
  try {
    const userId = await userIdFromRequest(req);
    if (!userId) return errorResponse("UNAUTHORIZED", 401);
    const res = await adminDb().from("telegram_links").select("account_id, linked_at").eq("user_id", userId).maybeSingle();
    if (res.error) return errorResponse("NOT_CONFIGURED", 503); // patch 116 not applied
    return NextResponse.json({ linked: !!res.data?.linked_at, accountId: res.data?.account_id ?? null });
  } catch {
    return errorResponse("UNAVAILABLE", 502);
  }
}

export async function POST(req: NextRequest) {
  const env = telegramEnv();
  if (!env) return errorResponse("NOT_CONFIGURED", 503);
  try {
    const userId = await userIdFromRequest(req);
    if (!userId) return errorResponse("UNAUTHORIZED", 401);
    const body = await readJsonBody(req, 1024);
    if (!body) return errorResponse("BAD_REQUEST", 400);
    const account = (await listAccounts(userId)).find((a) => a.id === body.accountId);

    const bot = await telegramApi<{ username: string }>("getMe");
    await telegramApi("setWebhook", {
      url: `https://${env.host}/api/telegram/webhook`,
      secret_token: webhookSecret(env.token),
      allowed_updates: ["message", "callback_query"],
    });
    const code = randomBytes(16).toString("hex");
    check(
      await adminDb().from("telegram_links").upsert(
        {
          user_id: userId,
          code_hash: sha256Hex(code),
          code_expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(),
          locale: toBotLocale(body.locale),
          ...(account ? { account_id: account.id } : {}),
        },
        { onConflict: "user_id" },
      ),
    );
    return NextResponse.json({ url: `https://t.me/${bot.username}?start=${code}` });
  } catch (err) {
    console.error("[telegram] connect failed:", err instanceof Error ? err.name : typeof err);
    return errorResponse("UNAVAILABLE", 502);
  }
}
