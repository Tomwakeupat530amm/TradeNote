"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useAccountStore } from "@/store/useAccountStore";
import { useAuthStore } from "@/store/useAuthStore";
import { usePayoutStore } from "@/store/usePayoutStore";
import { isHistoryReady, keysetFilter, TRADES_MAX_PAGES, TRADES_PAGE_SIZE, useTradeStore } from "@/store/useTradeStore";
import { useTradingDay } from "@/hooks/useTradingDay";
import { buildAccountsRisk, eligibleRiskAccounts, type AccountRiskRow } from "@/lib/accountsRisk";
import type { PropRiskTrade } from "@/lib/propRisk";

export const ACCOUNTS_RISK_FOCUS_MS = 30_000;

/** Full history (drawdown needs it) of several accounts; throws rather than return a partial list. */
export async function fetchRiskTrades(accountIds: readonly string[]): Promise<PropRiskTrade[]> {
  const loaded = new Map<string, PropRiskTrade>();
  let cursor: { date: string; id: string } | null = null;
  for (let page = 0; page < TRADES_MAX_PAGES; page++) {
    let query = supabase.from("trades").select("id, account_id, pnl, date").in("account_id", [...accountIds]);
    if (cursor) query = query.or(keysetFilter(cursor.date, cursor.id));
    const { data, error } = await query
      .order("date", { ascending: false })
      .order("id", { ascending: false })
      .limit(TRADES_PAGE_SIZE);
    if (error) throw error;
    // Stop on an EMPTY page only: a server max_rows below the page size must not truncate.
    if (!data || data.length === 0) return [...loaded.values()];
    for (const d of data) loaded.set(String(d.id), { accountId: d.account_id, pnl: Number(d.pnl), date: d.date });
    const last = data[data.length - 1];
    const next = { date: String(last.date), id: String(last.id) };
    if (cursor && cursor.date === next.date && cursor.id === next.id) throw new Error("STALLED");
    cursor = next;
  }
  throw new Error("TRUNCATED");
}

export interface AccountsRisk {
  status: "hidden" | "loading" | "error" | "ready";
  /** eligible accounts, for the skeleton */
  count: number;
  rows: AccountRiskRow[];
  retry: () => void;
}

/** `onlyIds`: just these accounts, from one of them up (Quick Log). Without it: the Dashboard panel, from two. */
export function useAccountsRisk(onlyIds?: readonly string[]): AccountsRisk {
  const userId = useAuthStore((s) => s.user?.id);
  const accounts = useAccountStore((s) => s.accounts);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const storeTrades = useTradeStore((s) => s.trades);
  const activeReady = useTradeStore((s) => isHistoryReady(s, activeAccountId));
  const payouts = usePayoutStore((s) => s.payouts);
  const tradingDay = useTradingDay();

  const eligible = useMemo(
    () => eligibleRiskAccounts(accounts).filter((a) => !onlyIds || onlyIds.includes(a.id)),
    [accounts, onlyIds],
  );
  const enabled = Boolean(userId) && eligible.length >= (onlyIds ? 1 : 2);
  const key = enabled ? `${userId}|${eligible.map((a) => a.id).sort().join(",")}` : "";

  const [result, setResult] = useState<{ key: string; trades: PropRiskTrade[] | null }>({ key: "", trades: null });
  const [now, setNow] = useState(() => new Date());
  const token = useRef(0);
  const startedAt = useRef(0);

  const load = useCallback(async () => {
    if (!key) return;
    const mine = ++token.current;
    startedAt.current = Date.now();
    let trades: PropRiskTrade[] | null = null;
    try {
      const ids = key.split("|")[1].split(",");
      const [rows] = await Promise.all([fetchRiskTrades(ids), usePayoutStore.getState().fetchAllPayouts()]);
      // Missing payouts would overstate the drawdown room. No payouts table (patch 110) = no payouts.
      const p = usePayoutStore.getState();
      if (!p.schemaUnavailable && (p.lastError || !p.allPayoutsLoaded)) throw new Error("PAYOUTS");
      trades = rows;
    } catch (err) {
      console.warn("[accountsRisk] load failed:", err);
    }
    if (mine !== token.current) return; // a newer load owns the state
    setNow(new Date());
    setResult({ key, trades });
  }, [key]);

  useEffect(() => {
    if (!key) return;
    void load();
    const onFocus = () => {
      setNow(new Date());
      if (Date.now() - startedAt.current >= ACCOUNTS_RISK_FOCUS_MS) void load();
    };
    // A logged / edited / deleted trade (same loaded account, new list), not an account switch.
    const unsubscribe = useTradeStore.subscribe((s, prev) => {
      if (s.trades !== prev.trades && s.isFullyLoaded && s.loadedAccountId === prev.loadedAccountId) void load();
    });
    const tick = setInterval(() => setNow(new Date()), 60_000); // trading-day rollover
    window.addEventListener("focus", onFocus);
    return () => {
      unsubscribe();
      clearInterval(tick);
      window.removeEventListener("focus", onFocus);
    };
  }, [key, load]);

  const fetched = result.key === key ? result.trades : null;
  const failed = result.key === key && result.trades === null;

  const rows = useMemo(() => {
    if (!enabled || !fetched || !tradingDay.tz) return [];
    // The store's list is newer for the active account (a trade just logged).
    const trades = activeReady
      ? [...fetched.filter((t) => t.accountId !== activeAccountId), ...storeTrades.filter((t) => t.accountId === activeAccountId)]
      : fetched;
    return buildAccountsRisk({ accounts: eligible, trades, payouts, tz: tradingDay.tz, now });
  }, [enabled, fetched, activeReady, storeTrades, activeAccountId, eligible, payouts, tradingDay.tz, now]);

  const retry = useCallback(() => {
    setResult({ key: "", trades: null });
    void load();
  }, [load]);

  const status = !enabled ? "hidden" : failed ? "error" : fetched && tradingDay.tz ? "ready" : "loading";
  return { status, count: eligible.length, rows, retry };
}
