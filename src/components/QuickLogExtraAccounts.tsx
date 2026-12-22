"use client";

import { useEffect, useState } from "react";
import clsx from "clsx";
import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import { loadHardStopTrades, useTradeStore } from "@/store/useTradeStore";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import type { Account } from "@/store/useAccountStore";
import { dailyLossLimit, evaluateHardStop } from "@/lib/hardStop";
import { dailyLimitReached, dailyLossLeft } from "@/lib/accountsRisk";
import { useFormat } from "@/lib/useFormat";
import type { PnlSign } from "@/lib/tradeForm";

/** What the user changed for one extra account; a missing/blank field follows the main amount. */
export interface ExtraAmount {
  pnl?: string;
  sign?: PnlSign;
}

interface Props {
  accounts: readonly Account[];
  selectedIds: readonly string[];
  /** Accounts already written by a save that partly failed. */
  savedIds: readonly string[];
  amounts: Record<string, ExtraAmount>;
  mainPnl: string;
  mainSign: PnlSign;
  onToggle: (id: string) => void;
  onAmountChange: (id: string, patch: ExtraAmount) => void;
}

export function QuickLogExtraAccounts(props: Props) {
  const { accounts, selectedIds, savedIds, amounts, mainPnl, mainSign, onToggle, onAmountChange } = props;
  const t = useTranslations("QuickLog");
  const selected = accounts.filter((a) => selectedIds.includes(a.id));

  return (
    <div className="space-y-2" data-testid="quicklog-extra-accounts">
      <div role="group" aria-label={t("also_log_to")} className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs font-semibold text-gray-400">{t("also_log_to")}</span>
        {accounts.map((a) => {
          const on = selectedIds.includes(a.id);
          return (
            <button
              key={a.id}
              type="button"
              aria-pressed={on}
              disabled={savedIds.includes(a.id)}
              // keeps focus in the amount field
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onToggle(a.id)}
              className={clsx(
                "flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-default",
                on
                  ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                  : "bg-white/5 text-gray-400 border-white/10 hover:text-white hover:bg-white/10",
              )}
            >
              {savedIds.includes(a.id) && <Check className="w-3 h-3" aria-hidden="true" />}
              {a.name}
            </button>
          );
        })}
      </div>
      {selected.map((a) => (
        <ExtraRow
          key={a.id}
          account={a}
          saved={savedIds.includes(a.id)}
          pnl={amounts[a.id]?.pnl ?? mainPnl}
          sign={amounts[a.id]?.sign ?? mainSign}
          placeholder={mainPnl}
          onChange={(patch) => onAmountChange(a.id, patch)}
        />
      ))}
    </div>
  );
}

/**
 * The store only holds the active account's history, so read this account's recent trades.
 * They cover today only: enough for the daily limit, not for the drawdown.
 */
function useDailyRoom(account: Account): { reached: boolean; left: number | null } {
  const trades = useTradeStore((s) => s.trades);
  const tz = usePreferenceStore((s) => s.preferences?.timezone ?? null);
  const prefsLoaded = usePreferenceStore((s) => s.prefsLoaded);
  const [room, setRoom] = useState<{ reached: boolean; left: number | null }>({ reached: false, left: null });

  useEffect(() => {
    if (dailyLossLimit(account.rules, account.initialBalance) === null) return;
    let cancelled = false;
    void loadHardStopTrades([account.id]).then((rows) => {
      if (cancelled || !rows) return;
      const e = evaluateHardStop({ trades: rows, account, now: new Date(), tz, prefsLoaded });
      // Without preferences "today" is a guess: no number then.
      setRoom({ reached: dailyLimitReached(e), left: prefsLoaded && tz ? dailyLossLeft(e) : null });
    });
    return () => {
      cancelled = true;
    };
    // `trades` changes after each save: read again.
  }, [account, tz, prefsLoaded, trades]);

  return room;
}

interface RowProps {
  account: Account;
  saved: boolean;
  pnl: string;
  sign: PnlSign;
  placeholder: string;
  onChange: (patch: ExtraAmount) => void;
}

function ExtraRow({ account, saved, pnl, sign, placeholder, onChange }: RowProps) {
  const t = useTranslations("QuickLog");
  const tHardStop = useTranslations("HardStop");
  const room = useDailyRoom(account);
  const fmt = useFormat();

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-gray-300 truncate">{account.name}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={saved}
            aria-label={t("extra_sign_label", { name: account.name })}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onChange({ sign: sign === "+" ? "-" : "+" })}
            className={clsx(
              "w-8 py-1 rounded-lg border border-white/10 bg-white/5 text-xs font-bold cursor-pointer disabled:opacity-60",
              sign === "+" ? "text-emerald-400" : "text-rose-400",
            )}
          >
            {sign}$
          </button>
          <input
            type="number"
            step="any"
            disabled={saved}
            aria-label={t("extra_pnl_label", { name: account.name })}
            value={pnl}
            placeholder={placeholder}
            onKeyDown={(e) => {
              if (e.key === "-" || e.key === "+") {
                e.preventDefault();
                onChange({ sign: e.key });
              }
            }}
            onChange={(e) => onChange({ pnl: e.target.value })}
            className="w-28 rounded-lg bg-gray-950/80 border border-white/10 px-2.5 py-1 text-sm font-bold font-mono tabular-nums text-white focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 disabled:opacity-60"
          />
        </div>
      </div>
      {!room.reached && room.left !== null && (
        <p className="mt-1 text-right text-[11px] text-gray-400" data-testid={`room-left-${account.id}`}>
          {t("room_today", { amount: fmt.money(Math.round(room.left), { decimals: 0 }) })}
        </p>
      )}
      {room.reached && (
        <p className="mt-1 text-right text-[11px] text-rose-300" data-testid={`after-limit-note-${account.id}`}>
          {account.name}: {tHardStop("afterLimitNote")}
        </p>
      )}
    </div>
  );
}
