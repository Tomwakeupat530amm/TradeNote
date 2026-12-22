/** Daily Vercel Cron (vercel.json): Bulenox reminders for every linked chat. */
import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { bulenoxReminders, isBulenoxMaster, isFridayInChicago } from "@/lib/telegram/bulenoxReminders";
import { accountPayouts, accountTrades, check, LINK_COLUMNS, listAccounts, userTimeZone, type Link } from "@/lib/telegram/data";
import { adminDb, errorResponse, sendMessage, sha256Hex, telegramEnv } from "@/lib/telegram/server";
import { toBotLocale } from "@/lib/telegram/text";

export const runtime = "nodejs";
export const maxDuration = 60;

async function remind(link: Link, now: Date): Promise<number> {
  const accounts = (await listAccounts(link.user_id)).filter(isBulenoxMaster);
  if (accounts.length === 0) return 0;
  const friday = isFridayInChicago(now);
  const [tz, trades, payouts] = await Promise.all([
    userTimeZone(link.user_id),
    Promise.all(accounts.map((a) => accountTrades(link.user_id, a.id))),
    Promise.all(friday ? accounts.map((a) => accountPayouts(link.user_id, a.id)) : []),
  ]);
  const reminders = bulenoxReminders({
    accounts, trades: trades.flat(), payouts: payouts.flat(), tz, now,
    locale: toBotLocale(link.locale), sent: link.alert_keys,
  });
  let alert_keys = link.alert_keys;
  for (const r of reminders) {
    await sendMessage(link.chat_id, r.text);
    // Recorded only after a successful send.
    alert_keys = { ...alert_keys, [r.key]: r.date };
    check(await adminDb().from("telegram_links").update({ alert_keys }).eq("user_id", link.user_id));
  }
  return reminders.length;
}

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return errorResponse("NOT_CONFIGURED", 503);
  // Constant time: both sides are hashed first, so lengths always match.
  const got = Buffer.from(sha256Hex(req.headers.get("authorization") ?? ""));
  if (!timingSafeEqual(got, Buffer.from(sha256Hex(`Bearer ${secret}`)))) return errorResponse("UNAUTHORIZED", 401);
  if (!telegramEnv()) return errorResponse("NOT_CONFIGURED", 503);
  try {
    // shortcut: one page of links (PostgREST caps at 1000) handled in turn; page and batch past that.
    const links = (check(await adminDb().from("telegram_links").select(LINK_COLUMNS)) ?? []) as Link[];
    const linked = links.filter((l) => l.linked_at && l.chat_id);
    const now = new Date();
    let sent = 0;
    for (const link of linked) {
      // One blocked chat or bad row must not stop the others.
      try {
        sent += await remind(link, now);
      } catch (err) {
        console.warn("[telegram] reminder failed:", err instanceof Error ? err.name : typeof err);
      }
    }
    return NextResponse.json({ ok: true, checked: linked.length, sent });
  } catch (err) {
    console.warn("[telegram] cron failed:", err instanceof Error ? err.name : typeof err);
    return errorResponse("UNAVAILABLE", 502);
  }
}
