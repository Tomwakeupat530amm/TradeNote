"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { isHistoryReady, keysetFilter, TRADES_MAX_PAGES, TRADES_PAGE_SIZE, useTradeStore } from "@/store/useTradeStore";
import type { ExistingTrade } from "@/lib/csvImport/duplicates";

/** Every trade of these accounts; throws rather than return a partial list (as `fetchRiskTrades`). */
async function fetchHistory(accountIds: readonly string[]): Promise<ExistingTrade[]> {
  const loaded = new Map<string, ExistingTrade>();
  let cursor: { date: string; id: string } | null = null;
  for (let page = 0; page < TRADES_MAX_PAGES; page++) {
    let query = supabase.from("trades").select("*").in("account_id", [...accountIds]);
    if (cursor) query = query.or(keysetFilter(cursor.date, cursor.id));
    const { data, error } = await query
      .order("date", { ascending: false })
      .order("id", { ascending: false })
      .limit(TRADES_PAGE_SIZE);
    if (error) throw error;
    if (!data || data.length === 0) return [...loaded.values()];
    for (const d of data) {
      loaded.set(String(d.id), {
        accountId: d.account_id,
        asset: d.asset,
        pnl: Number(d.pnl),
        date: d.date,
        externalId: d.external_id ?? null,
      });
    }
    const last = data[data.length - 1];
    const next = { date: String(last.date), id: String(last.id) };
    if (cursor && cursor.date === next.date && cursor.id === next.id) throw new Error("STALLED");
    cursor = next;
  }
  throw new Error("TRUNCATED");
}

/**
 * Existing trades of the target accounts, for duplicate checks. The store holds one account's
 * history; the others are read here. `session` changes per chosen file, so data is never reused.
 */
export function useImportHistory(targetIds: readonly string[], session: number) {
  const trades = useTradeStore((s) => s.trades);
  const readyId = useTradeStore((s) => (isHistoryReady(s, s.loadedAccountId) ? s.loadedAccountId : null));
  const missing = targetIds.filter((id) => id !== readyId).sort().join(",");
  const key = missing ? `${session}|${missing}` : "";
  const [result, setResult] = useState<{ key: string; trades: ExistingTrade[] | null }>({ key: "", trades: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    void fetchHistory(key.split("|")[1].split(","))
      .catch((err) => {
        console.warn("[csvImport] history load failed:", err);
        return null;
      })
      .then((rows) => {
        if (!cancelled) setResult({ key, trades: rows });
      });
    return () => {
      cancelled = true;
    };
  }, [key, attempt]);

  const fetched = result.key === key ? result.trades : null;
  const status: "loading" | "error" | "ready" = !key || fetched ? "ready" : result.key === key ? "error" : "loading";
  const existing = useMemo(
    () => [...trades.filter((t) => t.accountId === readyId), ...(fetched ?? [])],
    [trades, readyId, fetched],
  );
  const retry = useCallback(() => {
    setResult({ key: "", trades: null });
    setAttempt((n) => n + 1);
  }, []);

  return { status, existing, retry };
}
