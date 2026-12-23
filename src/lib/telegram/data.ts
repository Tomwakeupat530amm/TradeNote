/** Service-role reads. EVERY query filters by the verified user_id. */
import { buildAccountsRisk } from "@/lib/accountsRisk";
import { computeConsistencyGuidance, type ConsistencyGuidance } from "@/lib/dashboardMath";
import { netPnlOfTradingDay, tradingDayOf } from "@/lib/telegram/day";
import { computeConsistency, computePropRiskSnapshot, type PropRiskPayout } from "@/lib/propRisk";
import { adminDb } from "@/lib/telegram/server";
import type { Account, AccountRules } from "@/store/useAccountStore";

const PAGE = 1000;
const MAX_PAGES = 200;

export class DbError extends Error {
  /** Constraint / schema errors repeat forever; anything else is worth a Telegram retry. */
  readonly retryable: boolean;
  constructor(readonly code: string) {
    super(`DB_ERROR ${code}`);
    this.name = "DbError";
    this.retryable = !/^(22|23|42|PGRST)/.test(code);
  }
}

export function check<T>(res: { data: T; error: { code?: string } | null }): T {
  if (res.error) throw new DbError(res.error.code ?? "");
  return res.data;
}

export interface Link {
  user_id: string;
  chat_id: number;
  account_id: string | null;
  alert_keys: Record<string, unknown> | null;
  linked_at: string | null;
  locale: string | null;
}

export const LINK_COLUMNS = "user_id, chat_id, account_id, alert_keys, linked_at, locale";

export interface BotTrade {
  id: string;
  accountId: string;
  pnl: number;
  date: string;
}

/** Non-archived accounts of the user. */
export async function listAccounts(userId: string): Promise<(Account & { createdAt?: string })[]> {
  const rows = check(
    await adminDb().from("accounts").select("id, name, type, initial_balance, rules, created_at").eq("user_id", userId).order("name"),
  ) as { id: string; name: string; type: string; initial_balance: number; rules: AccountRules | null; created_at?: string }[] | null;
  return (rows ?? [])
    .map((r) => ({
      id: r.id,
      name: r.name,
      type: r.type,
      initialBalance: Number(r.initial_balance),
      rules: r.rules ?? ({ trailingMaxDrawdown: 0 } as AccountRules),
      createdAt: r.created_at,
    }))
    .filter((a) => a.rules.archived !== true);
}

export function targetAccount(accounts: Account[], accountId: string | null): Account | undefined {
  return accounts.find((a) => a.id === accountId) ?? accounts[0];
}

export async function userTimeZone(userId: string): Promise<string | null> {
  const row = check(await adminDb().from("user_preferences").select("timezone").eq("user_id", userId).maybeSingle());
  return (row as { timezone?: string } | null)?.timezone ?? null;
}

/** Full history of one account; pages until an EMPTY page, so a server max_rows cannot truncate. */
export async function accountTrades(userId: string, accountId: string): Promise<BotTrade[]> {
  const out: BotTrade[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const rows = check(
      await adminDb()
        .from("trades")
        .select("id, pnl, date")
        .eq("user_id", userId)
        .eq("account_id", accountId)
        .order("date")
        .order("id")
        .range(out.length, out.length + PAGE - 1),
    ) as { id: string; pnl: number; date: string }[] | null;
    if (!rows?.length) return out;
    for (const r of rows) out.push({ id: r.id, accountId, pnl: Number(r.pnl), date: r.date });
  }
  throw new DbError("TRUNCATED");
}

export async function accountPayouts(userId: string, accountId: string): Promise<PropRiskPayout[]> {
  const res = await adminDb().from("account_payouts").select("id, amount, date").eq("user_id", userId).eq("account_id", accountId);
  if (res.error?.code === "42P01" || res.error?.code === "PGRST205") return []; // pre-patch 110
  const rows = check(res) as { id: string; amount: number; date: string }[] | null;
  return (rows ?? []).map((p) => ({ id: p.id, accountId, amount: Number(p.amount), date: p.date }));
}

export interface Summary {
  todayPnl: number;
  dailyLeft: number | null;
  drawdownLeft: number | null;
  currentBalance: number;
  consistency: ConsistencyGuidance;
}

export async function accountSummary(userId: string, account: Account, now: Date = new Date()): Promise<Summary> {
  const [trades, payouts, tz] = await Promise.all([
    accountTrades(userId, account.id),
    accountPayouts(userId, account.id),
    userTimeZone(userId),
  ]);
  const { dayKey, zone, override } = tradingDayOf(account, tz, now);
  const [row] = buildAccountsRisk({ accounts: [account], trades, payouts, tz: zone, now });
  const snapshot = computePropRiskSnapshot(trades, account, { tz: zone, override, payouts, now });
  const consistency = computeConsistency(trades, account, zone, override, payouts);
  return {
    todayPnl: netPnlOfTradingDay(trades, dayKey, zone, override),
    dailyLeft: row?.daily?.left ?? null,
    drawdownLeft: row?.drawdown?.left ?? null,
    currentBalance: snapshot.currentBalance,
    consistency: computeConsistencyGuidance(consistency, trades, zone, override, now),
  };
}
