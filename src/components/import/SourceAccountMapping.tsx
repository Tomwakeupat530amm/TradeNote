"use client";

import { useTranslations } from "next-intl";
import { useFormat } from "@/lib/useFormat";
import { SKIP_TARGET, type SourceAccount } from "@/lib/csvImport/importPlan";
import type { Account } from "@/store/useAccountStore";

interface Props {
  sources: SourceAccount[];
  accounts: Account[];
  targets: Record<string, string>;
  onChange: (sourceName: string, target: string) => void;
}

/** A file with several broker accounts: one TradeNote account (or none) per source account. */
export function SourceAccountMapping({ sources, accounts, targets, onChange }: Props) {
  const t = useTranslations("CsvImport");
  const fmt = useFormat();

  return (
    <div data-testid="csv-account-mapping" className="rounded-lg border border-line bg-surface-2/40 p-3 space-y-2">
      <p className="text-xs font-semibold text-ink">{t("accounts_title", { count: sources.length })}</p>
      {sources.map((source) => (
        <div key={source.name} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
          <span className="min-w-0 flex-1 truncate font-medium text-ink">{source.name || t("account_unnamed")}</span>
          <span className="text-ink-muted">{t("accounts_trades", { count: source.count })}</span>
          <span className={`font-mono font-semibold ${source.netPnl >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
            {fmt.money(source.netPnl, { sign: "always" })}
          </span>
          <select
            aria-label={source.name || t("account_unnamed")}
            value={targets[source.name] ?? ""}
            onChange={(e) => onChange(source.name, e.target.value)}
            className="w-full sm:w-48 rounded-md border border-line bg-surface-1 px-2 py-1.5 text-xs text-ink"
          >
            <option value="" disabled>
              {t("account_choose")}
            </option>
            <option value={SKIP_TARGET}>{t("account_skip")}</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
      ))}
    </div>
  );
}
