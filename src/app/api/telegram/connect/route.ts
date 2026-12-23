import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { check, listAccounts } from "@/lib/telegram/data";
import {
  TelegramApiError, adminDb, anonDb, errorResponse, readJsonBody, sha256Hex, telegramApi, telegramEnv, userIdFromRequest,
  webhookSecret,
} from "@/lib/telegram/server";
import { toBotLocale } from "@/lib/telegram/text";

export const runtime = "nodejs";

const CODE_TTL_MS = 10 * 60 * 1000;

type Problem = "service_key" | "table" | "bot_token";

/** Which setup mistake a failed `telegram_links` read points to, if any. */
function readProblem(status: number, error: { code?: string; message?: string }): Problem | null {
  if (error.code === "42P01" || error.code === "PGRST205") return "table"; // patch 116 not applied
  const denied = status === 401 || status === 403 || error.code === "42501";
  return denied || /api key|jwt|permission denied/i.test(error.message ?? "") ? "service_key" : null;
}

function setupProblem(problem: Problem) {
  console.error("[telegram] setup:", problem);
  return NextResponse.json({ linked: false, accountId: null, problem });
}

/** Status for the Settings card. A non-200 means "do not show the card". */
export async function GET(req: NextRequest) {
  if (!telegramEnv()) return errorResponse("NOT_CONFIGURED", 503);
  try {
    // Not the service-role client: with a wrong service key it would answer 401 and hide the reason.
    const userId = await userIdFromRequest(req, anonDb());
    if (!userId) return errorResponse("UNAUTHORIZED", 401);
    const res = await adminDb().from("telegram_links").select("account_id, linked_at").eq("user_id", userId).maybeSingle();
    if (res.error) {
      const problem = readProblem(res.status, res.error);
      if (problem) return setupProblem(problem);
      console.error("[telegram] setup:", "read");
      return errorResponse("UNAVAILABLE", 503);
    }
    const linked = !!res.data?.linked_at;
    if (!linked) {
      try {
        await telegramApi("getMe");
      } catch (err) {
        // A timeout or Telegram outage says nothing about the token.
        if (err instanceof TelegramApiError && !err.retryable) return setupProblem("bot_token");
      }
    }
    return NextResponse.json({ linked, accountId: res.data?.account_id ?? null });
  } catch {
    return errorResponse("UNAVAILABLE", 502);
  }
}

export async function POST(req: NextRequest) {
  const env = telegramEnv();
  if (!env) return errorResponse("NOT_CONFIGURED", 503);
  let step = "request";
  try {
    const userId = await userIdFromRequest(req);
    if (!userId) return errorResponse("UNAUTHORIZED", 401);
    const body = await readJsonBody(req, 1024);
    if (!body) return errorResponse("BAD_REQUEST", 400);
    const account = (await listAccounts(userId)).find((a) => a.id === body.accountId);

    step = "getMe";
    const bot = await telegramApi<{ username: string }>("getMe");
    step = "setWebhook";
    await telegramApi("setWebhook", {
      url: `https://${env.host}/api/telegram/webhook`,
      secret_token: webhookSecret(env.token),
      allowed_updates: ["message", "callback_query"],
    });
    const code = randomBytes(16).toString("hex");
    step = "upsert";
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
    console.error("[telegram] connect failed:", step, err instanceof Error ? err.name : typeof err);
    return errorResponse("UNAVAILABLE", 502);
  }
}

/** Moves the linked account from `fromAccountId` to `toAccountId` (e.g. after a reset) if still pointing to it. */
export async function PATCH(req: NextRequest) {
  if (!telegramEnv()) return errorResponse("NOT_CONFIGURED", 503);
  try {
    const userId = await userIdFromRequest(req);
    if (!userId) return errorResponse("UNAUTHORIZED", 401);
    const body = await readJsonBody(req, 1024);
    if (!body) return errorResponse("BAD_REQUEST", 400);
    const fromAccountId = typeof body.fromAccountId === "string" ? body.fromAccountId.trim() : "";
    const toAccountId = typeof body.toAccountId === "string" ? body.toAccountId.trim() : "";
    if (!fromAccountId || !toAccountId || fromAccountId === toAccountId) {
      return errorResponse("BAD_REQUEST", 400);
    }

    const db = adminDb();
    const [fromRes, toRes] = await Promise.all([
      db.from("accounts").select("id").eq("user_id", userId).eq("id", fromAccountId).maybeSingle(),
      db.from("accounts").select("id, rules").eq("user_id", userId).eq("id", toAccountId).maybeSingle(),
    ]);
    const fromRow = check(fromRes) as { id: string } | null;
    const toRow = check(toRes) as { id: string; rules: { archived?: boolean } | null } | null;
    if (!fromRow || !toRow || toRow.rules?.archived === true) {
      return errorResponse("BAD_REQUEST", 400);
    }

    const updated = check(
      await db
        .from("telegram_links")
        .update({ account_id: toAccountId })
        .eq("user_id", userId)
        .eq("account_id", fromAccountId)
        .select("account_id"),
    ) as { account_id: string }[] | null;
    return NextResponse.json({ moved: (updated?.length ?? 0) > 0 });
  } catch (err) {
    console.error("[telegram] move failed:", err instanceof Error ? err.name : typeof err);
    return errorResponse("UNAVAILABLE", 502);
  }
}
