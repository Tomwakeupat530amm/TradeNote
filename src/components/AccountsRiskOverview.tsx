"use client";

import { AlertTriangle, Check, Lock } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge, Card, cn } from "@/components/ui";
import { useAccountsRisk } from "@/hooks/useAccountsRisk";
import { useAccountStore } from "@/store/useAccountStore";
import { EMPTY_VALUE } from "@/lib/format";
import { INACTIVITY_WARN_DAYS } from "@/lib/payoutRules";
import { useFormat } from "@/lib/useFormat";
import type { RiskMetric } from "@/lib/accountsRisk";

const ROW = "flex min-h-24 w-full flex-col justify-between gap-2 rounded-control border p-3";
const TEXT = { ok: "text-ink", warn: "text-warn", breach: "text-loss" } as const;
const BAR = { ok: "bg-profit", warn: "bg-warn", breach: "bg-loss" } as const;

function Metric({ label, metric }: { label: string; metric: RiskMetric | null }) {
  const t = useTranslations("AccountsRisk");
  const fmt = useFormat();
  const state = metric?.state ?? "ok";
  const Icon = state === "breach" ? Lock : AlertTriangle;
  return (
    <span className="block min-w-0">
      <span className="flex items-center gap-1 text-label text-ink-muted">
        <span className="truncate">{label}</span>
        {state === "warn" && <span className="shrink-0 text-warn">· {t("near_limit")}</span>}
      </span>
      <span className={cn("flex items-center gap-1 text-data font-semibold", TEXT[state])}>
        {state !== "ok" && <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />}
        <span className="truncate font-mono">
          {!metric ? EMPTY_VALUE : state === "breach" ? t("limit_reached") : fmt.money(Math.round(metric.left), { decimals: 0 })}
        </span>
      </span>
      <span className="mt-1 block h-1 overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
        {metric && (
          <span className={cn("block h-full", BAR[state])} style={{ width: `${Math.min(metric.ratio, 1) * 100}%` }} />
        )}
      </span>
    </span>
  );
}

/** Every prop account's room to its limits, most dangerous first. Renders nothing below 2 accounts. */
export function AccountsRiskOverview() {
  const t = useTranslations("AccountsRisk");
  const fmt = useFormat();
  const { status, count, rows, retry } = useAccountsRisk();
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const setActiveAccount = useAccountStore((s) => s.setActiveAccount);

  if (status === "hidden") return null;

  return (
    <Card as="section" padding="sm" className="space-y-2">
      <h3 className="text-label font-semibold text-ink-muted">{t("title")}</h3>
      {status === "error" ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-data text-ink-muted">
          {t("error")}
          <button type="button" onClick={retry} className="cursor-pointer font-semibold text-accent underline">
            {t("retry")}
          </button>
        </p>
      ) : status === "loading" ? (
        <div className="grid gap-2 lg:grid-cols-2" aria-busy="true" aria-label={t("loading")}>
          {Array.from({ length: count }, (_, i) => (
            <div key={i} className={cn(ROW, "animate-pulse border-line bg-surface-2")} />
          ))}
        </div>
      ) : (
        <ul className="grid gap-2 lg:grid-cols-2">
          {rows.map((row) => {
            const active = row.id === activeAccountId;
            const showInactive = row.inactiveDays !== null && row.inactiveDays >= INACTIVITY_WARN_DAYS;
            const hasPills = row.todayCount > 0 || row.payoutAvailable > 0 || showInactive || row.dailyTargetReached;
            return (
              <li key={row.id} className="min-w-0">
                <button
                  type="button"
                  onClick={() => setActiveAccount(row.id)}
                  aria-current={active ? "true" : undefined}
                  data-testid={`account-risk-${row.id}`}
                  className={cn(ROW, "cursor-pointer text-left hover:bg-surface-2", active ? "border-accent" : "border-line")}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1 text-data font-semibold text-ink">
                      <span className="truncate">{row.name}</span>
                      {active && <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />}
                    </span>
                    <span className="shrink-0 text-label text-ink-muted">
                      {t("today")}{" "}
                      <span
                        className={cn(
                          "font-mono font-semibold",
                          row.todayPnl > 0 ? "text-profit" : row.todayPnl < 0 ? "text-loss" : "text-ink",
                        )}
                      >
                        {fmt.money(Math.round(row.todayPnl), { decimals: 0, sign: "always" })}
                      </span>
                    </span>
                  </span>
                  <span className="grid grid-cols-2 gap-3">
                    <Metric label={t("daily_left")} metric={row.daily} />
                    <Metric label={t("drawdown_left")} metric={row.drawdown} />
                  </span>
                  {hasPills && (
                    <span data-testid={`account-risk-pills-${row.id}`} className="flex flex-wrap items-center gap-1.5">
                      {row.todayCount > 0 && <Badge tone="neutral">{t("today_trades", { count: row.todayCount })}</Badge>}
                      {row.dailyTargetReached && <Badge tone="profit">{t("target_hit")}</Badge>}
                      {row.payoutAvailable > 0 && (
                        <Badge tone="profit">
                          {t("withdraw_pill", { amount: fmt.money(Math.round(row.payoutAvailable), { decimals: 0 }) })}
                        </Badge>
                      )}
                      {showInactive && (
                        <Badge tone="warn">
                          <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                          {t("inactive_pill", { count: row.inactiveDays! })}
                        </Badge>
                      )}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
