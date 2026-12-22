"use client";

import { useEffect, useState } from "react";
import clsx from "clsx";
import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import { loadHardStopTrades, useTradeStore } from "@/store/useTradeStore";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import type { Account } from "@/store/useAccountStore";
import { dailyLossLimit, evaluateHardStop } from "@/lib/hardStop";
import { dailyLimitReached, type AccountRiskRow } from "@/lib/accountsRisk";
import { useAccountsRisk } from "@/hooks/useAccountsRisk";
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
  // Empty while loading or failed; nothing is requested until an account is selected.
  const { rows } = useAccountsRisk(selectedIds);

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
          risk={rows.find((r) => r.id === a.id)}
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

/** The store only holds the active account's history, so read today's trades for the limit note. */
function useLimitReached(account: Account): boolean {
  const trades = useTradeStore((s) => s.trades);
  const tz = usePreferenceStore((s) => s.preferences?.timezone ?? null);
  const prefsLoaded = usePreferenceStore((s) => s.prefsLoaded);
  const [reached, setReached] = useState(false);

  useEffect(() => {
    if (dailyLossLimit(account.rules, account.initialBalance) === null) return;
    let cancelled = false;
    void loadHardStopTrades([account.id]).then((rows) => {
      if (cancelled || !rows) return;
      setReached(dailyLimitReached(evaluateHardStop({ trades: rows, account, now: new Date(), tz, prefsLoaded })));
    });
    return () => {
      cancelled = true;
    };
    // `trades` changes after each save: read again.
  }, [account, tz, prefsLoaded, trades]);

  return reached;
}

interface RowProps {
  account: Account;
  risk: AccountRiskRow | undefined;
  saved: boolean;
  pnl: string;
  sign: PnlSign;
  placeholder: string;
  onChange: (patch: ExtraAmount) => void;
}

function ExtraRow({ account, risk, saved, pnl, sign, placeholder, onChange }: RowProps) {
  const t = useTranslations("QuickLog");
  const tHardStop = useTranslations("HardStop");
  const reached = useLimitReached(account);
  const fmt = useFormat();
  const money = (n: number) => fmt.money(Math.round(n), { decimals: 0 });
  const roomText = [
    risk?.daily && t("room_today", { amount: money(risk.daily.left) }),
    risk?.drawdown && t("room_drawdown", { amount: money(risk.drawdown.left) }),
  ].filter(Boolean).join(" · ");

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
      {!reached && risk?.daily?.state !== "breach" && roomText && (
        <p className="mt-1 text-right text-[11px] text-gray-400" data-testid={`room-left-${account.id}`}>
          {roomText}
        </p>
      )}
      {reached && (
        <p className="mt-1 text-right text-[11px] text-rose-300" data-testid={`after-limit-note-${account.id}`}>
          {account.name}: {tHardStop("afterLimitNote")}
        </p>
      )}
    </div>
  );
}
