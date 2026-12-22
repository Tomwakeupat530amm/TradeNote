"use client";

import { useMemo } from "react";
import { useTradingDay } from "@/hooks/useTradingDay";
import { detectAutoMistakes } from "@/lib/autoMistakes";
import { useAccountStore } from "@/store/useAccountStore";
import { useTradeStore } from "@/store/useTradeStore";

/** Auto mistakes over the account's full history; null until the account and timezone are known. */
export function useAutoMistakes(accountId: string | null | undefined) {
  const trades = useTradeStore((s) => s.trades);
  const account = useAccountStore((s) => s.accounts).find((a) => a.id === accountId);
  const { tz } = useTradingDay();
  return useMemo(
    () => (account && tz ? detectAutoMistakes(trades.filter((t) => t.accountId === account.id), account, tz) : null),
    [trades, account, tz],
  );
}
