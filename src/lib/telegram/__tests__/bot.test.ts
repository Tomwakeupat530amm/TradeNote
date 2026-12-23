import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST as webhook } from "@/app/api/telegram/webhook/route";
import { GET as status, PATCH as moveLink, POST as connect } from "@/app/api/telegram/connect/route";
import { POST as alert } from "@/app/api/telegram/alert/route";
import { POST as disconnect } from "@/app/api/telegram/disconnect/route";
import { pickAlerts } from "@/lib/telegram/alerts";
import { sha256Hex, webhookSecret } from "@/lib/telegram/server";
import { buildNewTrade } from "@/lib/tradeForm";
import { toTradeInsertRow } from "@/lib/tradeRow";
import { createFakeDb } from "./fakeDb";

let db = createFakeDb();
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: (table: string) => db.from(table),
    auth: { getUser: async (jwt: string) => ({ data: { user: jwt === "jwt-a" ? { id: "user-a" } : null }, error: null }) },
  }),
}));

const sent: { method: string; body: Record<string, unknown> }[] = [];
const ACCOUNT_A = "aaaaaaaa-0000-4000-8000-000000000001";
const ACCOUNT_A2 = "aaaaaaaa-0000-4000-8000-000000000002";
const ACCOUNT_B = "bbbbbbbb-0000-4000-8000-000000000001";
const NOW = new Date("2026-03-10T15:00:00Z");
const rules = { trailingMaxDrawdown: 2000, maxDailyLoss: 500, maxDailyLossType: "$", enableHardStop: true };

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost/api/telegram/${path}`, { method: "POST", headers, body: JSON.stringify(body) });
const patch = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost/api/telegram/${path}`, { method: "PATCH", headers, body: JSON.stringify(body) });
const deliver = (update: unknown, secret: string = webhookSecret("tok")) =>
  webhook(post("webhook", update, { "x-telegram-bot-api-secret-token": secret }));
let messageId = 0;
const message = (text: string, chat = 100, id = ++messageId) => ({
  message: { message_id: id, date: NOW.getTime() / 1000, chat: { id: chat, type: "private" }, from: {}, text },
});
const press = (data: string, chat = 100) => ({
  callback_query: { id: "q", from: {}, data, message: { chat: { id: chat, type: "private" } } },
});
const replies = () => sent.filter((s) => s.method === "sendMessage").map((s) => String(s.body.text));
const trades = () => db.tables.trades ?? [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  db = createFakeDb();
  sent.length = 0;
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "tok");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://supabase.test");
  vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "app.test");
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    sent.push({ method: url.split("/").pop()!, body: JSON.parse(init.body) });
    return Response.json({ result: { username: "testbot" } });
  });
  db.tables.accounts = [
    { id: ACCOUNT_A, user_id: "user-a", name: "Apex", type: "Funded", initial_balance: 50000, rules },
    { id: ACCOUNT_B, user_id: "user-b", name: "Other", type: "Funded", initial_balance: 50000, rules },
  ];
  db.tables.telegram_links = [
    { user_id: "user-a", chat_id: 100, account_id: ACCOUNT_A, alert_keys: {}, linked_at: NOW.toISOString(), locale: "en" },
  ];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("webhook guard", () => {
  it.each([["wrong", "nope"], ["missing", ""]])("%s secret -> 401, no DB call", async (_n, secret) => {
    const res = await deliver(message("MNQ -120"), secret);
    expect(res.status).toBe(401);
    expect(db.calls).toEqual([]);
  });

  it("missing env -> fixed error on every route", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    for (const res of [
      await deliver(message("MNQ -1")),
      await status(new NextRequest("http://localhost/api/telegram/connect")),
      await connect(post("connect", {})),
      await moveLink(patch("connect", {})),
      await disconnect(post("disconnect", {})),
      await alert(post("alert", {})),
    ]) {
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "NOT_CONFIGURED" });
    }
    expect(db.calls).toEqual([]);
  });

  it("ignores groups, bots, edited and forwarded messages", async () => {
    const base = message("MNQ -120").message;
    for (const patch of [{ chat: { id: 100, type: "group" } }, { from: { is_bot: true } }, { edit_date: 1 }, { forward_date: 1 }]) {
      expect((await deliver({ message: { ...base, ...patch } })).status).toBe(200);
    }
    expect(db.calls).toEqual([]);
  });

  it("unlinked chat only hears about Settings", async () => {
    await deliver(message("MNQ -120", 999));
    expect(replies()).toEqual([expect.stringContaining("Cài đặt")]);
    expect(trades()).toEqual([]);
  });
});

describe("linking", () => {
  const code = "c".repeat(32);
  const pending = (expires: string) =>
    db.tables.telegram_links.push({ user_id: "user-b", code_hash: sha256Hex(code), code_expires_at: expires, locale: "vi", alert_keys: {} });
  const linkOfB = () => db.tables.telegram_links.find((l) => l.user_id === "user-b")!;

  it("expired code links nothing", async () => {
    pending("2026-03-10T14:59:00Z");
    await deliver(message(`/start ${code}`, 200));
    expect(linkOfB().chat_id).toBeUndefined();
  });

  it("a code works once", async () => {
    pending("2026-03-10T15:09:00Z");
    await deliver(message(`/start ${code}`, 200));
    expect(linkOfB().chat_id).toBe(200);
    await deliver(message(`/start ${code}`, 300));
    expect(linkOfB().chat_id).toBe(200);
    expect(replies()[1]).toContain("Cài đặt");
  });

  it("connect stores only the hash and registers the webhook", async () => {
    const res = await connect(post("connect", { accountId: ACCOUNT_B }, { authorization: "Bearer jwt-a" }));
    const { url } = await res.json();
    const sentCode = new URL(url).searchParams.get("start")!;
    const link = db.tables.telegram_links[0];
    expect(link.code_hash).toBe(sha256Hex(sentCode));
    expect(link.account_id).toBe(ACCOUNT_A); // another user's account id is ignored
    expect(sent.find((s) => s.method === "setWebhook")!.body.url).toBe("https://app.test/api/telegram/webhook");
  });
});

describe("trades", () => {
  it("stores the same row Quick Log would, once per update", async () => {
    const update = message("mnq -120 rushed", 100, 7);
    await deliver(update);
    await deliver(update);
    expect(trades()).toHaveLength(1);
    const built = buildNewTrade(
      { asset: "mnq", lotSize: "1", pnl: "120", pnlSign: "-", riskAmount: "100", notes: "rushed" },
      ACCOUNT_A,
      NOW,
    );
    if (!built.ok) throw new Error(built.error);
    const expected = toTradeInsertRow({ ...built.value, externalId: "tg:100:7" }, "user-a", null);
    expect(trades()[0]).toEqual({ id: expect.any(String), ...expected });
    expect(replies()).toHaveLength(2);
    expect(replies()[1]).toBe(replies()[0]);
    expect(replies()[0]).toContain("Daily loss left: $380.00");
  });

  it("refuses another user's account and trade", async () => {
    db.tables.trades = [{ id: ACCOUNT_B, user_id: "user-b", account_id: ACCOUNT_B, date: NOW.toISOString(), external_id: "tg:5:5" }];
    await deliver(press(`a:${ACCOUNT_B}`));
    await deliver(press(`d:${ACCOUNT_B}`));
    expect(db.tables.telegram_links[0].account_id).toBe(ACCOUNT_A);
    expect(trades()).toHaveLength(1);
    expect(replies()).toEqual(["Not found.", "Not found."]);
  });

  it("switches the target between own accounts", async () => {
    db.tables.accounts.push({ id: ACCOUNT_A2, user_id: "user-a", name: "Beta", type: "Funded", initial_balance: 1000, rules });
    await deliver(press(`a:${ACCOUNT_A2}`));
    expect(db.tables.telegram_links[0].account_id).toBe(ACCOUNT_A2);
  });

  it("deletes its own trade, but not on a locked day", async () => {
    await deliver(message("MNQ -100"));
    await deliver(press(`d:${trades()[0].id}`));
    expect(trades()).toEqual([]);
    await deliver(message("MNQ -600"));
    sent.length = 0;
    await deliver(press(`d:${trades()[0].id}`));
    expect(trades()).toHaveLength(1);
    expect(replies()).toEqual([expect.stringContaining("Locked")]);
  });
});

describe("copy to the other accounts", () => {
  const BETA = ACCOUNT_A2;
  const GAMMA = "aaaaaaaa-0000-4000-8000-000000000003";
  const account = (id: string, name: string, extra: object) => ({
    id, user_id: "user-a", name, type: "Funded", initial_balance: 50000, rules: { ...rules, ...extra },
  });
  const addAccounts = () =>
    db.tables.accounts.push(
      account(BETA, "Beta", { trailingMaxDrawdown: 4000 }),
      account(GAMMA, "Gamma", { trailingMaxDrawdown: 1000 }),
      account("aaaaaaaa-0000-4000-8000-000000000004", "Old", { archived: true }),
    );
  type Keyboard = { inline_keyboard: { text: string; callback_data: string }[][] };
  const keyboard = () => (sent.filter((s) => s.method === "sendMessage" && s.body.reply_markup).at(-1)!.body.reply_markup as Keyboard).inline_keyboard;
  const copyButton = () => keyboard().flat().find((b) => b.callback_data.startsWith("c:"));
  const pressCopy = async (text = "MNQ -120 rushed") => {
    await deliver(message(text, 100, 7));
    const data = copyButton()!.callback_data;
    const update = {
      callback_query: {
        id: "q", from: {}, data, message: { chat: { id: 100, type: "private" }, message_id: 55, reply_markup: { inline_keyboard: keyboard() } },
      },
    };
    sent.length = 0;
    await deliver(update);
    return update;
  };

  it("shows no button with one account", async () => {
    await deliver(message("MNQ -120"));
    expect(copyButton()).toBeUndefined();
  });

  it("copies once, with each account's own risk, skipping archived", async () => {
    addAccounts();
    await deliver(message("MNQ -120 rushed", 100, 7));
    expect(copyButton()!.text).toBe("Also log to the other 2");
    expect(Buffer.byteLength(copyButton()!.callback_data)).toBeLessThanOrEqual(64);

    const update = await pressCopy();
    const copies = trades().slice(1);
    expect(copies.map((t) => [t.account_id, t.pnl, t.risk_amount, t.external_id])).toEqual([
      [BETA, -120, 200, `tg:100:7:${BETA}`],
      [GAMMA, -120, 50, `tg:100:7:${GAMMA}`],
    ]);
    for (const copy of copies) expect(copy).toMatchObject({ asset: "MNQ", notes: "rushed", date: trades()[0].date });
    expect(replies()[0].split("\n")).toEqual([
      expect.stringContaining("Beta: -$120.00 · Daily loss left: $380.00"),
      expect.stringContaining("Gamma: -$120.00"),
    ]);
    expect(keyboard().map((r) => r[0].callback_data)).toEqual(copies.map((t) => `d:${t.id}`));
    const edited = sent.find((s) => s.method === "editMessageReplyMarkup")!.body;
    expect(edited.message_id).toBe(55);
    expect(JSON.stringify(edited.reply_markup)).not.toContain('"c:');

    await deliver(update);
    expect(trades()).toHaveLength(3);
    await deliver(press(`d:${copies[0].id}`));
    expect(trades()).toHaveLength(2);
  });

  it("names a failed account, keeps the other, and keeps the button", async () => {
    addAccounts();
    const from = db.from;
    db.from = (table: string) => {
      const chain = from(table);
      const insert = chain.insert;
      chain.insert = (value) =>
        [value].flat()[0].account_id === BETA
          ? ({ select: () => ({ single: async () => ({ data: null, error: { code: "08006" } }) }) } as never)
          : insert(value);
      return chain;
    };
    await pressCopy();
    expect(trades().map((t) => t.account_id)).toEqual([ACCOUNT_A, GAMMA]);
    expect(replies()[0]).toContain("Beta: not saved");
    expect(sent.some((s) => s.method === "editMessageReplyMarkup")).toBe(false);
  });

  it("stays inside the source account's firm", async () => {
    db.tables.accounts[0] = { ...db.tables.accounts[0], name: "B1", type: "Bulenox - Funded" };
    db.tables.accounts.push(
      { ...account(BETA, "Bulenox 2", {}), type: "Prop - Funded" },
      { ...account(GAMMA, "Vesta", {}), type: "Vest - Funded" },
    );
    await deliver(message("MNQ -120", 100, 7));
    expect(copyButton()!.text).toBe("Also log to the other 1");
    expect(replies()[0]).toMatch(/\nOther accounts: Bulenox 2$/);
    await pressCopy();
    expect(trades().map((t) => t.account_id)).toEqual([ACCOUNT_A, BETA]);
    expect(replies().join()).not.toContain("Vesta");
  });

  it("shows no button when no other account is of the same firm", async () => {
    db.tables.accounts.push({ ...account(BETA, "Beta", {}), type: "Vest - Funded" });
    await deliver(message("MNQ -120"));
    expect(copyButton()).toBeUndefined();
    expect(replies()[0]).not.toContain("Other accounts");
  });

  it("cuts the named accounts after three", async () => {
    addAccounts();
    db.tables.accounts.push(account("aaaaaaaa-0000-4000-8000-000000000005", "Delta", {}), account("aaaaaaaa-0000-4000-8000-000000000006", "Eta", {}));
    await deliver(message("MNQ -120"));
    expect(replies()[0]).toContain("Other accounts: Beta, Gamma, Delta…");
  });

  it("deleting the original lists the copies still there", async () => {
    addAccounts();
    await pressCopy();
    const [original, ...copies] = trades().map((t) => t.id);
    sent.length = 0;
    await deliver(press(`d:${copies[0]}`));
    await deliver(press(`d:${original}`));
    expect(replies()).toEqual(["Trade deleted.", "Trade deleted. Still on: Gamma"]);
    expect(keyboard()).toEqual([[{ text: "Delete: Gamma", callback_data: `d:${copies[1]}` }]]);
  });

  it("runs the loss alerts for each account that got a copy", async () => {
    addAccounts();
    await pressCopy("MNQ -450");
    const alerts = replies().slice(1).join("\n");
    expect(alerts).toContain("Warning (Beta)");
    expect(alerts).toContain("Warning (Gamma)");
  });
});

describe("alerts", () => {
  const trade = (id: string, pnl: number) => ({ id, accountId: ACCOUNT_A, pnl, date: NOW.toISOString() });

  it("sends each kind once, and the streak again only for a new streak", () => {
    let state = { day: "d" };
    const step = (list: number[], level: "ok" | "warn" | "breach") => {
      const res = pickAlerts(list.map((p, i) => trade(String(i), p)), level, state);
      state = res.next;
      return res.kinds;
    };
    expect(step([-1], "ok")).toEqual([]);
    expect(step([-1, -1], "warn")).toEqual(["warn", "streak"]);
    expect(step([-1, -1, -1], "warn")).toEqual([]);
    expect(step([-1, -1, -1, 5, -1, -1], "breach")).toEqual(["limit", "streak"]);
    expect(step([-1, -1, -1, 5, -1, -1], "warn")).toEqual([]);
  });

  it("the app endpoint alerts once for an own account only", async () => {
    db.tables.trades = [{ id: "t1", user_id: "user-a", account_id: ACCOUNT_A, pnl: -450, date: NOW.toISOString() }];
    const call = (accountId: string) => alert(post("alert", { accountId }, { authorization: "Bearer jwt-a" }));
    expect((await call(ACCOUNT_B)).status).toBe(400);
    await call(ACCOUNT_A);
    await call(ACCOUNT_A);
    expect(replies()).toEqual([expect.stringContaining("90% of daily loss used")]);
  });

  it("alerts once per day when maxTradesPerDay is reached", async () => {
    expect(pickAlerts([trade("1", 10)], "ok", { day: "d" }, true)).toMatchObject({
      kinds: ["max_trades"],
      next: { day: "d", maxTrades: true },
    });
    expect(pickAlerts([trade("1", 10)], "ok", { day: "d", maxTrades: true }, true).kinds).toEqual([]);

    db.tables.accounts[0] = { ...db.tables.accounts[0], rules: { ...rules, maxTradesPerDay: 2 } };
    await deliver(message("MNQ +50"));
    expect(replies().join("\n")).not.toContain("daily trade limit reached");
    await deliver(message("MNQ +50"));
    expect(replies().join("\n")).toContain("Apex: daily trade limit reached (2/2)");
    sent.length = 0;
    await deliver(message("MNQ +50"));
    expect(replies().join("\n")).not.toContain("daily trade limit reached");
  });

  it("alerts once per day when dailyProfitTarget is reached and shows target line in summaryLines", async () => {
    expect(pickAlerts([trade("1", 500)], "ok", { day: "d" }, false, true)).toMatchObject({
      kinds: ["daily_target"],
      next: { day: "d", dailyTarget: true },
    });
    expect(pickAlerts([trade("1", 500)], "ok", { day: "d", dailyTarget: true }, false, true).kinds).toEqual([]);

    db.tables.accounts[0] = {
      ...db.tables.accounts[0],
      rules: { ...rules, dailyProfitTarget: 500, dailyProfitTargetType: "$" },
    };
    await deliver(message("MNQ +200"));
    expect(replies()[0]).toContain("Daily profit target left: +$300.00");
    expect(replies().join("\n")).not.toContain("Daily profit target reached (Apex)");

    sent.length = 0;
    await deliver(message("MNQ +350"));
    expect(replies()[0]).toContain("Daily profit target reached (+$500.00) — done for today");
    expect(replies()[1]).toContain("Daily profit target reached (Apex): +$550.00 / +$500.00.");

    // Subsequent trade the same day does NOT re-send the daily target alert (deduped in alert_keys)
    sent.length = 0;
    await deliver(message("MNQ +50"));
    expect(replies()).toHaveLength(1);
    expect(replies()[0]).toContain("Daily profit target reached (+$500.00) — done for today");
  });
});

describe("broker-match double-count guard", () => {
  type Keyboard = { inline_keyboard: { text: string; callback_data: string }[][] };
  const lastKeyboard = () =>
    (sent.filter((s) => s.method === "sendMessage" && s.body.reply_markup).at(-1)!.body.reply_markup as Keyboard).inline_keyboard;
  const matchButton = () => lastKeyboard().flat().find((b) => b.callback_data.startsWith("b:"));
  const matchAt = new Date(NOW.getTime() - 15 * 60 * 1000).toISOString();

  it("adds no warning or button without a recent balance match", async () => {
    db.tables.accounts[0] = { ...db.tables.accounts[0], rules: { ...rules, brokerMatch: { at: matchAt, threshold: 48500 } } };
    await deliver(message("MNQ +400"));
    expect(matchButton()).toBeUndefined();
    expect(replies()[0]).not.toContain("recently matched");
  });

  it("warns and shifts trade date before match.at when tapped, refreshing balance and room", async () => {
    db.tables.accounts[0] = {
      ...db.tables.accounts[0],
      rules: { ...rules, drawdownMode: "Static", brokerMatch: { at: matchAt, balance: 50400 } },
    };
    await deliver(message("MNQ +400", 100, 11));
    expect(replies()[0]).toContain("recently matched");
    expect(replies()[0]).toContain("Drawdown left: $2,800.00");
    const btn = matchButton()!;
    expect(btn.text).toBe("Already in matched balance");
    expect(Buffer.byteLength(btn.callback_data)).toBeLessThanOrEqual(64);

    const kb = lastKeyboard();
    sent.length = 0;
    await deliver({
      callback_query: {
        id: "q", from: {}, data: btn.callback_data,
        message: { chat: { id: 100, type: "private" }, message_id: 77, reply_markup: { inline_keyboard: kb } },
      },
    });
    expect(trades()[0].date).toBe(new Date(new Date(matchAt).getTime() - 1000).toISOString());
    const edited = sent.find((s) => s.method === "editMessageReplyMarkup")!.body;
    expect(edited.message_id).toBe(77);
    expect(JSON.stringify(edited.reply_markup)).not.toContain('"b:');
    expect(replies()[0]).toContain("Balance: $50,400.00");
    expect(replies()[0]).toContain("Drawdown left: $2,400.00");
  });

  it("refuses another user's trade and blocks when Hard Stop locked", async () => {
    db.tables.accounts[0] = { ...db.tables.accounts[0], rules: { ...rules, brokerMatch: { at: matchAt, balance: 49400 } } };
    db.tables.trades = [{ id: ACCOUNT_B, user_id: "user-b", account_id: ACCOUNT_B, date: NOW.toISOString(), external_id: "tg:5:5" }];
    await deliver(press(`b:${ACCOUNT_B}`));
    expect(replies()).toEqual(["Not found."]);

    await deliver(message("MNQ -600", 100, 12));
    const lockedId = trades()[1].id;
    const origDate = trades()[1].date;
    sent.length = 0;
    await deliver(press(`b:${lockedId}`));
    expect(trades()[1].date).toBe(origDate);
    expect(replies()).toEqual([expect.stringContaining("Locked")]);
  });
});

describe("consistency headroom in summaryLines", () => {
  it("shows safeTodayHeadroom when in profit and violation guidance when over limit", async () => {
    db.tables.accounts[0] = { ...db.tables.accounts[0], rules: { ...rules, consistencyPercent: 20 } };
    await deliver(message("MNQ -200"));
    expect(replies()[0]).not.toContain("Safe profit headroom");
    expect(replies()[0]).not.toContain("Consistency over");

    db.tables.trades = [];
    sent.length = 0;
    await deliver(message("MNQ +400"));
    expect(replies()[0]).toContain("Consistency over 20%: earn $1,600 more on other days");

    db.tables.trades = [
      { id: "d1", user_id: "user-a", account_id: ACCOUNT_A, pnl: 400, date: "2026-03-04T15:00:00Z" },
      { id: "d2", user_id: "user-a", account_id: ACCOUNT_A, pnl: 400, date: "2026-03-05T15:00:00Z" },
      { id: "d3", user_id: "user-a", account_id: ACCOUNT_A, pnl: 400, date: "2026-03-06T15:00:00Z" },
      { id: "d4", user_id: "user-a", account_id: ACCOUNT_A, pnl: 400, date: "2026-03-08T15:00:00Z" },
      { id: "d5", user_id: "user-a", account_id: ACCOUNT_A, pnl: 400, date: "2026-03-09T15:00:00Z" },
    ];
    sent.length = 0;
    await deliver(message("MNQ +400"));
    expect(replies()[0]).toContain("Safe profit headroom today: +$100 (≤ 20%)");
  });
});

describe("PATCH /api/telegram/connect", () => {
  it("moves link atomically only when user owns both accounts and link points to fromAccountId", async () => {
    db.tables.accounts.push({ id: ACCOUNT_A2, user_id: "user-a", name: "Apex #2", type: "Funded", initial_balance: 50000, rules });
    const call = (body: unknown, auth = "Bearer jwt-a") =>
      moveLink(patch("connect", body, auth ? { authorization: auth } : {}));

    expect((await call({ fromAccountId: ACCOUNT_A, toAccountId: ACCOUNT_A2 }, "")).status).toBe(401);
    expect((await call({ fromAccountId: ACCOUNT_A, toAccountId: ACCOUNT_B })).status).toBe(400);
    expect((await call({ fromAccountId: ACCOUNT_A, toAccountId: ACCOUNT_A })).status).toBe(400);

    const moved = await call({ fromAccountId: ACCOUNT_A, toAccountId: ACCOUNT_A2 });
    expect(moved.status).toBe(200);
    expect(await moved.json()).toEqual({ moved: true });
    expect(db.tables.telegram_links[0].account_id).toBe(ACCOUNT_A2);

    // Link now points to ACCOUNT_A2: repeating from ACCOUNT_A is a safe no-op.
    const noop = await call({ fromAccountId: ACCOUNT_A, toAccountId: ACCOUNT_A2 });
    expect(noop.status).toBe(200);
    expect(await noop.json()).toEqual({ moved: false });
    expect(db.tables.telegram_links[0].account_id).toBe(ACCOUNT_A2);
  });

  it("rejects moving to an archived account", async () => {
    db.tables.accounts.push({
      id: ACCOUNT_A2, user_id: "user-a", name: "Old", type: "Funded", initial_balance: 50000, rules: { ...rules, archived: true },
    });
    const res = await moveLink(patch("connect", { fromAccountId: ACCOUNT_A, toAccountId: ACCOUNT_A2 }, { authorization: "Bearer jwt-a" }));
    expect(res.status).toBe(400);
    expect(db.tables.telegram_links[0].account_id).toBe(ACCOUNT_A);
  });
});
