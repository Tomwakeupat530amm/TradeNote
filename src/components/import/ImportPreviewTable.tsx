"use client";

import { useTranslations } from "next-intl";
import { CheckCircle2, Copy } from "lucide-react";
import { useFormat } from "@/lib/useFormat";
import type { PreviewRow } from "@/lib/csvImport/importPlan";

const PREVIEW_LIMIT = 8;

interface Props {
  rows: PreviewRow[];
  /** keys of "logged by hand?" rows the user brought back */
  restored: ReadonlySet<string>;
  showAccount: boolean;
  onToggle: (key: string) => void;
}

export function ImportPreviewTable({ rows, restored, showAccount, onToggle }: Props) {
  const t = useTranslations("CsvImport");
  const fmt = useFormat();
  // A skipped row can hide a real loss: every one is listed, first.
  const flagged = rows.filter((r) => r.status === "manual");
  const others = rows.filter((r) => r.status !== "manual");
  const shown = [...flagged, ...others.slice(0, Math.max(0, PREVIEW_LIMIT - flagged.length))];

  return (
                                        <div className="space-y-1.5">
                      <p className="text-xs font-medium text-ink-muted">
                        {t("preview_title", {
                          shown: shown.length,
                          total: rows.length,
                        })}
                      </p>
                      <div className="overflow-x-auto rounded-lg border border-line">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-line bg-surface-2/60 text-ink-muted">
                            <tr>
                              <th className="px-2.5 py-2 font-medium">{t("th_date")}</th>
                              <th className="px-2.5 py-2 font-medium">{t("th_asset")}</th>
                              <th className="px-2.5 py-2 font-medium">{t("th_side")}</th>
                              <th className="px-2.5 py-2 font-medium text-right">{t("th_size")}</th>
                              <th className="px-2.5 py-2 font-medium text-right">{t("th_net_pnl")}</th>
                              <th className="px-2.5 py-2 font-medium text-right">{t("th_risk")}</th>
                              <th className="px-2.5 py-2 font-medium text-right">{t("th_status")}</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-line">
                            {shown.map((row, idx) => {
                              const manual = row.status === "manual";
                              const back = manual && restored.has(row.key);
                              return (

                              <tr
                                key={`${row.key}-${idx}`}
                                onClick={manual ? () => onToggle(row.key) : undefined}
                                className={manual && !back ? "bg-amber-500/10 cursor-pointer" : manual ? "bg-surface-1 cursor-pointer" : "bg-surface-1"}
                              >
                                <td className="px-2.5 py-1.5 font-mono text-ink-muted whitespace-nowrap">
                                  {(row.trade.date ?? "").slice(0, 16).replace("T", " ")}
                                </td>
                                <td className="px-2.5 py-1.5 font-semibold text-ink">
                                  {row.trade.asset}
                                  {showAccount && row.trade.sourceAccount && (
                                    <span className="block font-normal text-ink-muted">{row.trade.sourceAccount}</span>
                                  )}
                                </td>
                                <td className="px-2.5 py-1.5 text-ink-muted">{row.trade.side ?? "—"}</td>
                                <td className="px-2.5 py-1.5 font-mono text-right text-ink">
                                  {row.trade.lotSize}
                                </td>
                                <td
                                  className={`px-2.5 py-1.5 font-mono text-right font-semibold ${
                                    row.trade.pnl >= 0 ? "text-emerald-400" : "text-rose-400"
                                  }`}
                                >
                                  {fmt.money(row.trade.pnl, { sign: "always" })}
                                </td>
                                <td className="px-2.5 py-1.5 font-mono text-right text-ink-muted">
                                  {row.trade.riskAmount != null
                                    ? fmt.money(row.trade.riskAmount)
                                    : t("unrated_risk")}
                                </td>
                                <td className="px-2.5 py-1.5 text-right whitespace-nowrap">
                                  {row.status === "new" && (
                                    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-emerald-400">
                                      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                      {t("status_new")}
                                    </span>
                                  )}
                                  {manual && (
                                    // The row's onClick does the toggle; the button makes it keyboard reachable.
                                    <button
                                      type="button"
                                      aria-pressed={back}
                                      className={`cursor-pointer rounded-md border px-1.5 py-0.5 font-semibold ${
                                        back
                                          ? "border-emerald-500/40 text-emerald-400"
                                          : "border-amber-500/60 bg-amber-500/20 text-amber-300"
                                      }`}
                                    >
                                      {back ? t("status_restored") : t(row.late ? "status_manual_late" : "status_manual")}
                                    </button>
                                  )}
                                  {row.status === "excluded" && (
                                    <span className="text-ink-muted">{t("account_skip")}</span>
                                  )}
                                  {row.status === "duplicate" && (
                                    <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-1.5 py-0.5 text-amber-400">
                                      <Copy className="h-3 w-3" aria-hidden="true" />
                                      {t("status_duplicate")}
                                    </span>
                                  )}
                                </td>
                              </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
  );
}
