/** Handles one Telegram update. Everything in it is untrusted. */
import { preMatchDate } from "@/lib/brokerMatch";
import { formatMoney, formatR } from "@/lib/format";
import { assertMutationAllowed, dailyProfitTargetStatus } from "@/lib/hardStop";
import { suggestedRiskInput } from "@/lib/risk";
import { buildNewTrade } from "@/lib/tradeForm";
import { toTradeInsertRow } from "@/lib/tradeRow";
import { sendAlerts } from "@/lib/telegram/alerts";
import {
  accountSummary, accountTrades, check, DbError, LINK_COLUMNS, listAccounts, targetAccount, userTimeZone,
  type Link, type Summary,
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
  callback_query?: {
    id: string; from?: From; data?: string;
    message?: { chat: Chat; message_id?: number; reply_markup?: { inline_keyboard?: Buttons } };
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** First word of the platform in "Platform - Status"; "Prop" is the app's blank platform. */
function firmOf(a: Account): string {
  const word = a.type.split(" - ")[0].trim().split(/\s+/)[0].toLowerCase();
  if (word && word !== "prop") return word;
  return /\bbulenox\b/i.test(`${a.name} ${a.type}`) ? "bulenox" : "";
}

/** The accounts a copy may write to: the other ones of the source account's firm. */
function copyTargets(accounts: Account[], sourceId: string): Account[] {
  const source = accounts.find((a) => a.id === sourceId);
  return source ? accounts.filter((a) => a.id !== sourceId && firmOf(a) === firmOf(source)) : [];
}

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

function formatSummaryLines(account: Account, s: Summary, locale: BotLocale): string[] {
  const line = (key: BotKey, values: Record<string, string | number>) => botText(locale, key, values);
  const targetStatus = dailyProfitTargetStatus(s.todayPnl, account.rules, account.initialBalance);
  const lines = [
    line("account", { account: account.name }),
    line("today", { pnl: formatMoney(s.todayPnl, { sign: "always" }) }),
    ...(s.dailyLeft === null ? [] : [line("daily_left", { left: formatMoney(s.dailyLeft) })]),
    ...(s.drawdownLeft === null ? [] : [line("drawdown_left", { left: formatMoney(s.drawdownLeft) })]),
    ...(targetStatus === null
      ? []
      : [
          targetStatus.reached
            ? line("daily_target_hit", { target: formatMoney(targetStatus.target, { sign: "always" }) })
            : line("daily_target_left", { remaining: formatMoney(targetStatus.remaining, { sign: "always" }) }),
        ]),
  ];
  if (s.consistency.status === "safe" && s.consistency.safeTodayHeadroom !== null) {
    lines.push(
      line("consistency_headroom", {
        headroom: formatMoney(Math.floor(s.consistency.safeTodayHeadroom), { decimals: 0 }),
        limit: s.consistency.limit,
      }),
    );
  } else if (s.consistency.status === "violated" && s.consistency.profitNeededToClear !== null) {
    lines.push(
      line("consistency_violated", {
        need: formatMoney(Math.ceil(s.consistency.profitNeededToClear), { decimals: 0 }),
        limit: s.consistency.limit,
      }),
    );
  }
  return lines;
}

async function summaryLines(userId: string, account: Account, locale: BotLocale): Promise<string[]> {
  return formatSummaryLines(account, await accountSummary(userId, account), locale);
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

/** Saves one trade under `externalId` unless it already exists. Null = the values were rejected. */
async function saveTrade(userId: string, externalId: string, account: Account, parsed: ParsedTrade, at: Date): Promise<SavedTrade | null> {
  // Looked up across accounts: the target may have changed between a delivery and its retry.
  const existing = await findByExternalId(userId, externalId);
  if (existing) return existing;
  const built = buildNewTrade(
    {
      asset: parsed.asset,
      lotSize: "1",
      pnl: String(Math.abs(parsed.pnl)),
      pnlSign: parsed.pnl < 0 ? "-" : "+",
      riskAmount: suggestedRiskInput(account),
      notes: parsed.note,
    },
    account.id,
    at,
  );
  if (!built.ok) return null;
  const row = toTradeInsertRow({ ...built.value, externalId }, userId, null);
  const res = await adminDb().from("trades").insert([row]).select("id, account_id, asset, pnl, r_multiple").single();
  if (res.error?.code !== "23505") return check(res) as SavedTrade;
  const saved = await findByExternalId(userId, externalId);
  if (!saved) throw new DbError("");
  return saved;
}

// The trade is saved and answered: an alert failure must not make Telegram redeliver.
async function alertSafely(link: Link, account: Account): Promise<void> {
  await sendAlerts(link, account).catch((err: unknown) => console.warn("[telegram] alert skipped:", err instanceof Error ? err.name : typeof err));
}

async function logTrade(link: Link, locale: BotLocale, parsed: ParsedTrade, messageId: number, at: Date): Promise<void> {
  const accounts = await listAccounts(link.user_id);
  const target = targetAccount(accounts, link.account_id);
  if (!target) return sendMessage(link.chat_id, botText(locale, "no_account"));
  const saved = await saveTrade(link.user_id, `tg:${link.chat_id}:${messageId}`, target, parsed, at);
  if (!saved) return sendMessage(link.chat_id, botText(locale, "format"));

  const account = accounts.find((a) => a.id === saved.account_id) ?? target;
  const r = saved.r_multiple === null ? "" : ` · ${formatR(Number(saved.r_multiple), { sign: "always" })}`;
  const head = botText(locale, "saved", { asset: saved.asset, pnl: formatMoney(Number(saved.pnl), { sign: "always" }), r });
  const buttons: Buttons = [[{ text: botText(locale, "btn_delete"), callback_data: `d:${saved.id}` }]];
  const recentMatch = preMatchDate(account, at) !== null;
  if (recentMatch) buttons.push([{ text: botText(locale, "btn_pre_match"), callback_data: `b:${saved.id}` }]);
  const others = copyTargets(accounts, saved.account_id);
  if (others.length > 0) buttons.push([{ text: botText(locale, "btn_copy", { n: others.length }), callback_data: `c:${saved.id}` }]);
  if (accounts.length > 1) {
    buttons.push([{ text: botText(locale, "btn_account"), callback_data: "m" }]);
  }
  const lines = [head, ...(await summaryLines(link.user_id, account, locale))];
  if (recentMatch) lines.push(botText(locale, "pre_match_warn"));
  if (others.length > 0) {
    const names = others.slice(0, 3).map((a) => a.name).join(", ") + (others.length > 3 ? "…" : "");
    lines.push(botText(locale, "other_accounts", { names }));
  }
  await sendMessage(link.chat_id, lines.join("\n"), buttons);
  await alertSafely(link, account);
}

/** Copies a logged message to the other accounts of the same firm. External id = original + account, so repeats add nothing. */
async function copyTrade(link: Link, locale: BotLocale, tradeId: string, messageId: number | undefined, keyboard: Buttons): Promise<void> {
  const source = check(
    await adminDb().from("trades").select("account_id, asset, pnl, notes, date, external_id").eq("user_id", link.user_id).eq("id", tradeId).maybeSingle(),
  ) as { account_id: string; asset: string; pnl: number; notes: string | null; date: string; external_id: string | null } | null;
  // Only a typed message can be copied, never a copy of a copy.
  if (!source?.external_id || !new RegExp(`^tg:${link.chat_id}:\\d+$`).test(source.external_id)) {
    return sendMessage(link.chat_id, botText(locale, "not_found"));
  }
  const parsed: ParsedTrade = { asset: source.asset, pnl: Number(source.pnl), note: source.notes ?? "" };
  const lines: string[] = [];
  const buttons: Buttons = [];
  const done: Account[] = [];
  let failed = false;
  for (const account of copyTargets(await listAccounts(link.user_id), source.account_id)) {
    let saved: SavedTrade | null = null;
    try {
      saved = await saveTrade(link.user_id, `${source.external_id}:${account.id}`, account, parsed, new Date(source.date));
    } catch (err) {
      console.warn("[telegram] copy failed:", err instanceof Error ? err.name : typeof err);
    }
    if (!saved) {
      failed = true;
      lines.push(botText(locale, "copy_failed", { account: account.name }));
      continue;
    }
    done.push(account);
    buttons.push([{ text: botText(locale, "btn_delete_copy", { account: account.name }), callback_data: `d:${saved.id}` }]);
    // The row is saved: a failed room-left read only shortens its line.
    const room = await summaryLines(link.user_id, account, locale).then((all) => all.slice(2), () => []);
    lines.push([`${account.name}: ${formatMoney(Number(saved.pnl), { sign: "always" })}`, ...room].join(" · "));
  }
  if (lines.length === 0) return sendMessage(link.chat_id, botText(locale, "not_found"));
  await sendMessage(link.chat_id, lines.join("\n"), buttons);
  // Kept after a failure so it can be pressed again; saved accounts are not saved twice.
  if (!failed && messageId !== undefined) {
    const inline_keyboard = keyboard.filter((row) => !row.some((b) => b.callback_data === `c:${tradeId}`));
    await telegramApi("editMessageReplyMarkup", { chat_id: link.chat_id, message_id: messageId, reply_markup: { inline_keyboard } }).catch(() => {});
  }
  for (const account of done) await alertSafely(link, account);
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
  if (UUID.test(id) && data.startsWith("c:")) {
    return copyTrade(link, locale, id, query.message?.message_id, query.message?.reply_markup?.inline_keyboard ?? []);
  }
  if (UUID.test(id) && data.startsWith("b:")) {
    return markPreMatch(link, locale, id, query.message?.message_id, query.message?.reply_markup?.inline_keyboard ?? []);
  }
}

async function markPreMatch(
  link: Link,
  locale: BotLocale,
  tradeId: string,
  messageId: number | undefined,
  keyboard: Buttons,
): Promise<void> {
  const db = adminDb();
  const trade = check(
    await db.from("trades").select("id, account_id, date, external_id").eq("user_id", link.user_id).eq("id", tradeId).maybeSingle(),
  ) as { id: string; account_id: string; date: string; external_id: string | null } | null;
  const accounts = trade ? await listAccounts(link.user_id) : [];
  const account = trade && accounts.find((a) => a.id === trade.account_id);
  if (!trade || !account || !trade.external_id?.startsWith("tg:")) {
    return sendMessage(link.chat_id, botText(locale, "not_found"));
  }

  const now = new Date();
  const targetDate = preMatchDate(account, now);
  if (!targetDate) {
    if (messageId !== undefined) {
      const inline_keyboard = keyboard.filter((row) => !row.some((b) => b.callback_data === `b:${tradeId}`));
      await telegramApi("editMessageReplyMarkup", {
        chat_id: link.chat_id,
        message_id: messageId,
        reply_markup: { inline_keyboard },
      }).catch(() => {});
    }
    return sendMessage(link.chat_id, botText(locale, "not_found"));
  }

  // The DB trigger lets service_role through, so THIS check is what enforces Hard Stop.
  const [trades, tz] = await Promise.all([accountTrades(link.user_id, account.id), userTimeZone(link.user_id)]);
  const decision = assertMutationAllowed({
    op: "update",
    accountId: account.id,
    account,
    before: { date: trade.date },
    after: { date: targetDate.toISOString() },
    trades,
    tz,
    now,
  });
  if (!decision.allowed) return sendMessage(link.chat_id, botText(locale, "pre_match_locked"));

  check(await db.from("trades").update({ date: targetDate.toISOString() }).eq("user_id", link.user_id).eq("id", trade.id));
  if (messageId !== undefined) {
    const inline_keyboard = keyboard.filter((row) => !row.some((b) => b.callback_data === `b:${tradeId}`));
    await telegramApi("editMessageReplyMarkup", {
      chat_id: link.chat_id,
      message_id: messageId,
      reply_markup: { inline_keyboard },
    }).catch(() => {});
  }
  const summary = await accountSummary(link.user_id, account, now);
  const lines = [
    botText(locale, "pre_match_done", { balance: formatMoney(summary.currentBalance) }),
    ...formatSummaryLines(account, summary, locale),
  ];
  await sendMessage(link.chat_id, lines.join("\n"));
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
  const accounts = trade ? await listAccounts(link.user_id) : [];
  const account = trade && accounts.find((a) => a.id === trade.account_id);
  if (!trade || !account || !trade.external_id?.startsWith("tg:")) return sendMessage(link.chat_id, botText(locale, "not_found"));

  // The DB trigger lets service_role through, so THIS check is what enforces Hard Stop.
  const [trades, tz] = await Promise.all([accountTrades(link.user_id, account.id), userTimeZone(link.user_id)]);
  const decision = assertMutationAllowed({
    op: "delete", accountId: account.id, account, before: { date: trade.date }, trades, tz, now: new Date(),
  });
  if (!decision.allowed) return sendMessage(link.chat_id, botText(locale, "delete_locked"));
  // shortcut: a screenshot added later in the app is left to Settings > orphan cleanup.
  check(await db.from("trades").delete().eq("user_id", link.user_id).eq("id", trade.id));
  const copies = check(
    await db.from("trades").select("id, account_id").eq("user_id", link.user_id).like("external_id", `${trade.external_id}:%`),
  ) as { id: string; account_id: string }[] | null;
  const left = (copies ?? []).flatMap((c) => {
    const on = accounts.find((a) => a.id === c.account_id);
    return on ? [{ id: c.id, name: on.name }] : [];
  });
  if (left.length === 0) return sendMessage(link.chat_id, botText(locale, "deleted"));
  await sendMessage(
    link.chat_id,
    botText(locale, "deleted_still", { names: left.map((c) => c.name).join(", ") }),
    left.map((c) => [{ text: botText(locale, "btn_delete_copy", { account: c.name }), callback_data: `d:${c.id}` }]),
  );
}
