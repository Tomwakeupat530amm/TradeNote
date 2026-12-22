/** Handles one Telegram update. Everything in it is untrusted. */
import { formatMoney, formatR } from "@/lib/format";
import { assertMutationAllowed } from "@/lib/hardStop";
import { suggestedRiskInput } from "@/lib/risk";
import { buildNewTrade } from "@/lib/tradeForm";
import { toTradeInsertRow } from "@/lib/tradeRow";
import { sendAlerts } from "@/lib/telegram/alerts";
import {
  accountSummary, accountTrades, check, DbError, LINK_COLUMNS, listAccounts, targetAccount, userTimeZone, type Link,
} from "@/lib/telegram/data";
import { parseTradeMessage, type ParsedTrade } from "@/lib/telegram/parse";
import { adminDb, sendMessage, sha256Hex, telegramApi, type Buttons } from "@/lib/telegram/server";
import { botText, toBotLocale, type BotKey, type BotLocale } from "@/lib/telegram/text";
import type { Account } from "@/store/useAccountStore";

interface Chat { id: number; type: string }
interface From { is_bot?: boolean }
export interface TelegramUpdate {
  message?: {
    message_id: number; date: number; chat: Chat; from?: From; text?: string;
    edit_date?: number; forward_date?: number; forward_origin?: unknown;
  };
  callback_query?: { id: string; from?: From; data?: string; message?: { chat: Chat } };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function handleUpdate(update: TelegramUpdate): Promise<void> {
  if (update.callback_query) return handleCallback(update.callback_query);
  const msg = update.message;
  if (!msg || msg.chat?.type !== "private" || !msg.from || msg.from.is_bot) return;
  if (msg.edit_date || msg.forward_date || msg.forward_origin || typeof msg.text !== "string") return;

  const chatId = msg.chat.id;
  const text = msg.text.trim();
  const [first, argument] = text.split(/\s+/);
  const command = first.startsWith("/") ? first.split("@")[0].toLowerCase() : null;
  if (command === "/start" && argument) return handleStart(chatId, argument);

  const link = await findLink(chatId);
  if (!link) return sendMessage(chatId, botText("vi", "not_linked"));
  const locale = toBotLocale(link.locale);
  if (command === "/today") return sendToday(link, locale);
  if (command === "/account") return sendPicker(link, locale);
  if (command) return sendMessage(chatId, botText(locale, "help"));
  const parsed = parseTradeMessage(text);
  if (!parsed) return sendMessage(chatId, botText(locale, "format"));
  return logTrade(link, locale, parsed, msg.message_id, new Date(msg.date * 1000));
}

async function findLink(chatId: number): Promise<Link | null> {
  const row = check(await adminDb().from("telegram_links").select(LINK_COLUMNS).eq("chat_id", chatId).maybeSingle()) as Link | null;
  return row?.linked_at ? row : null;
}

async function handleStart(chatId: number, code: string): Promise<void> {
  const db = adminDb();
  const hash = sha256Hex(code);
  const now = new Date().toISOString();
  const pending = check(
    await db.from("telegram_links").select("user_id").eq("code_hash", hash).gt("code_expires_at", now).maybeSingle(),
  ) as { user_id: string } | null;
  if (!pending) {
    const link = await findLink(chatId);
    return sendMessage(chatId, botText(toBotLocale(link?.locale), link ? "help" : "not_linked"));
  }
  // chat_id is unique: the person in this chat moves it from any other login.
  check(await db.from("telegram_links").update({ chat_id: null, linked_at: null }).eq("chat_id", chatId).neq("user_id", pending.user_id));
  // Conditional on the hash, so the code works once even when two updates race.
  const linked = check(
    await db
      .from("telegram_links")
      .update({ chat_id: chatId, linked_at: now, code_hash: null, code_expires_at: null })
      .eq("user_id", pending.user_id)
      .eq("code_hash", hash)
      .select(LINK_COLUMNS),
  ) as Link[] | null;
  if (!linked?.length) return;
  const account = targetAccount(await listAccounts(pending.user_id), linked[0].account_id);
  const locale = toBotLocale(linked[0].locale);
  await sendMessage(chatId, account ? botText(locale, "linked", { account: account.name }) : botText(locale, "no_account"));
}

async function summaryLines(userId: string, account: Account, locale: BotLocale): Promise<string[]> {
  const s = await accountSummary(userId, account);
  const line = (key: BotKey, values: Record<string, string>) => botText(locale, key, values);
  return [
    line("account", { account: account.name }),
    line("today", { pnl: formatMoney(s.todayPnl, { sign: "always" }) }),
    ...(s.dailyLeft === null ? [] : [line("daily_left", { left: formatMoney(s.dailyLeft) })]),
    ...(s.drawdownLeft === null ? [] : [line("drawdown_left", { left: formatMoney(s.drawdownLeft) })]),
  ];
}

async function sendToday(link: Link, locale: BotLocale): Promise<void> {
  const account = targetAccount(await listAccounts(link.user_id), link.account_id);
  if (!account) return sendMessage(link.chat_id, botText(locale, "no_account"));
  await sendMessage(link.chat_id, (await summaryLines(link.user_id, account, locale)).join("\n"));
}

async function sendPicker(link: Link, locale: BotLocale): Promise<void> {
  const accounts = await listAccounts(link.user_id);
  if (accounts.length === 0) return sendMessage(link.chat_id, botText(locale, "no_account"));
  const current = targetAccount(accounts, link.account_id)?.id;
  const buttons: Buttons = accounts.map((a) => [{ text: a.id === current ? `✓ ${a.name}` : a.name, callback_data: `a:${a.id}` }]);
  await sendMessage(link.chat_id, botText(locale, "choose"), buttons);
}

interface SavedTrade { id: string; account_id: string; asset: string; pnl: number; r_multiple: number | null }

async function findByExternalId(userId: string, externalId: string): Promise<SavedTrade | null> {
  const rows = check(
    await adminDb().from("trades").select("id, account_id, asset, pnl, r_multiple").eq("user_id", userId).eq("external_id", externalId).limit(1),
  ) as SavedTrade[] | null;
  return rows?.[0] ?? null;
}

async function logTrade(link: Link, locale: BotLocale, parsed: ParsedTrade, messageId: number, at: Date): Promise<void> {
  const accounts = await listAccounts(link.user_id);
  const target = targetAccount(accounts, link.account_id);
  if (!target) return sendMessage(link.chat_id, botText(locale, "no_account"));
  const externalId = `tg:${link.chat_id}:${messageId}`;

  // Looked up across accounts: the target may have changed between a delivery and its retry.
  let saved = await findByExternalId(link.user_id, externalId);
  if (!saved) {
    const built = buildNewTrade(
      {
        asset: parsed.asset,
        lotSize: "1",
        pnl: String(Math.abs(parsed.pnl)),
        pnlSign: parsed.pnl < 0 ? "-" : "+",
        riskAmount: suggestedRiskInput(target),
        notes: parsed.note,
      },
      target.id,
      at,
    );
    if (!built.ok) return sendMessage(link.chat_id, botText(locale, "format"));
    const row = toTradeInsertRow({ ...built.value, externalId }, link.user_id, null);
    const res = await adminDb().from("trades").insert([row]).select("id, account_id, asset, pnl, r_multiple").single();
    if (res.error?.code === "23505") saved = await findByExternalId(link.user_id, externalId);
    else saved = check(res) as SavedTrade;
    if (!saved) throw new DbError("");
  }

  const account = accounts.find((a) => a.id === saved.account_id) ?? target;
  const r = saved.r_multiple === null ? "" : ` · ${formatR(Number(saved.r_multiple), { sign: "always" })}`;
  const head = botText(locale, "saved", { asset: saved.asset, pnl: formatMoney(Number(saved.pnl), { sign: "always" }), r });
  const buttons: Buttons = [[{ text: botText(locale, "btn_delete"), callback_data: `d:${saved.id}` }]];
  if (accounts.length > 1) buttons.push([{ text: botText(locale, "btn_account"), callback_data: "m" }]);
  await sendMessage(link.chat_id, [head, ...(await summaryLines(link.user_id, account, locale))].join("\n"), buttons);
  // The trade is saved and answered: an alert failure must not make Telegram redeliver.
  await sendAlerts(link, account).catch((err: unknown) => console.warn("[telegram] alert skipped:", err instanceof Error ? err.name : typeof err));
}

async function handleCallback(query: NonNullable<TelegramUpdate["callback_query"]>): Promise<void> {
  const chat = query.message?.chat;
  if (!chat || chat.type !== "private" || !query.from || query.from.is_bot) return;
  // Stops the button spinner; a stale query id is not worth a retry.
  await telegramApi("answerCallbackQuery", { callback_query_id: query.id }).catch(() => {});
  const link = await findLink(chat.id);
  if (!link) return sendMessage(chat.id, botText("vi", "not_linked"));
  const locale = toBotLocale(link.locale);
  const data = String(query.data ?? "");
  if (data === "m") return sendPicker(link, locale);
  const id = data.slice(2);
  if (UUID.test(id) && data.startsWith("a:")) return chooseAccount(link, locale, id);
  if (UUID.test(id) && data.startsWith("d:")) return deleteTrade(link, locale, id);
}

async function chooseAccount(link: Link, locale: BotLocale, accountId: string): Promise<void> {
  const account = (await listAccounts(link.user_id)).find((a) => a.id === accountId);
  if (!account) return sendMessage(link.chat_id, botText(locale, "not_found"));
  check(await adminDb().from("telegram_links").update({ account_id: account.id }).eq("user_id", link.user_id));
  await sendMessage(link.chat_id, botText(locale, "chosen", { account: account.name }));
}

async function deleteTrade(link: Link, locale: BotLocale, tradeId: string): Promise<void> {
  const db = adminDb();
  const trade = check(
    await db.from("trades").select("id, account_id, date, external_id").eq("user_id", link.user_id).eq("id", tradeId).maybeSingle(),
  ) as { id: string; account_id: string; date: string; external_id: string | null } | null;
  const account = trade && (await listAccounts(link.user_id)).find((a) => a.id === trade.account_id);
  if (!trade || !account || !trade.external_id?.startsWith("tg:")) return sendMessage(link.chat_id, botText(locale, "not_found"));

  // The DB trigger lets service_role through, so THIS check is what enforces Hard Stop.
  const [trades, tz] = await Promise.all([accountTrades(link.user_id, account.id), userTimeZone(link.user_id)]);
  const decision = assertMutationAllowed({
    op: "delete", accountId: account.id, account, before: { date: trade.date }, trades, tz, now: new Date(),
  });
  if (!decision.allowed) return sendMessage(link.chat_id, botText(locale, "delete_locked"));
  // shortcut: a screenshot added later in the app is left to Settings > orphan cleanup.
  check(await db.from("trades").delete().eq("user_id", link.user_id).eq("id", trade.id));
  await sendMessage(link.chat_id, botText(locale, "deleted"));
}
