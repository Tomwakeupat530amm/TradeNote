/**
 * The ONE holder of the Supabase service-role client and the bot token. Server only
 * (the `server-only` package is not installed, so the guard is a runtime check).
 * RLS does NOT apply here: every query made with `adminDb()` must filter by user_id.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";

if (typeof window !== "undefined") throw new Error("lib/telegram/server is server only");

export type TelegramErrorCode = "NOT_CONFIGURED" | "UNAUTHORIZED" | "BAD_REQUEST" | "UNAVAILABLE";

export function errorResponse(code: TelegramErrorCode, status: number) {
  return NextResponse.json({ error: code }, { status });
}

export function telegramEnv() {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  return token && serviceKey && supabaseUrl && host ? { token, serviceKey, supabaseUrl, host } : null;
}

let admin: { key: string; client: SupabaseClient } | null = null;

export function adminDb(): SupabaseClient {
  const env = telegramEnv();
  if (!env) throw new Error("NOT_CONFIGURED");
  const key = `${env.supabaseUrl}|${env.serviceKey}`;
  if (admin?.key !== key) {
    admin = { key, client: createClient(env.supabaseUrl, env.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } }) };
  }
  return admin.client;
}

/** Public-key client: verifies a user even when the service key is wrong. */
export function anonDb(): SupabaseClient {
  const env = telegramEnv();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!env || !anonKey) return adminDb();
  return createClient(env.supabaseUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** user id of a verified Supabase access token, else null. */
export async function userIdFromRequest(req: NextRequest, db?: SupabaseClient): Promise<string | null> {
  const header = req.headers.get("authorization");
  const token = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return null;
  const { data, error } = await (db ?? adminDb()).auth.getUser(token);
  return error || !data.user ? null : data.user.id;
}

/** JSON object body within `maxBytes`; `{}` when empty; null when too large or not an object. */
export async function readJsonBody(req: NextRequest, maxBytes: number): Promise<Record<string, unknown> | null> {
  if (Number(req.headers.get("content-length") ?? 0) > maxBytes) return null;
  const raw = await req.text();
  if (Buffer.byteLength(raw) > maxBytes) return null;
  if (raw === "") return {};
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function webhookSecret(token: string): string {
  return sha256Hex(`tradenote-webhook:${token}`);
}

/** Constant time: both sides are hashed first, so lengths always match. */
export function secretMatches(header: string | null, token: string): boolean {
  if (!header) return false;
  return timingSafeEqual(Buffer.from(sha256Hex(header)), Buffer.from(sha256Hex(webhookSecret(token))));
}

export class TelegramApiError extends Error {
  constructor(readonly retryable: boolean) {
    super("TELEGRAM_API_ERROR");
    this.name = "TelegramApiError";
  }
}

/** Plain Bot API call. The URL holds the token, so errors never carry it. */
export async function telegramApi<T = unknown>(method: string, body: Record<string, unknown> = {}): Promise<T> {
  const env = telegramEnv();
  if (!env) throw new Error("NOT_CONFIGURED");
  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${env.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new TelegramApiError(true);
  }
  if (!res.ok) throw new TelegramApiError(res.status === 429 || res.status >= 500);
  return ((await res.json()) as { result: T }).result;
}

export type Buttons = { text: string; callback_data: string }[][];

export async function sendMessage(chatId: number, text: string, buttons?: Buttons): Promise<void> {
  await telegramApi("sendMessage", { chat_id: chatId, text, ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}) });
}
