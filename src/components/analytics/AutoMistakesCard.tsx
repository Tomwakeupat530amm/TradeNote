"use client";

import clsx from "clsx";
import { useTranslations } from "next-intl";
import { useAutoMistakes } from "@/hooks/useAutoMistakes";
import { summarizeAutoMistakes } from "@/lib/autoMistakes";
import { useFormat } from "@/lib/useFormat";
import type { Trade } from "@/store/useTradeStore";

/** `trades` = the timeframe-filtered list; detection itself runs on the full history. */
export function AutoMistakesCard({ accountId, trades }: { accountId: string | null; trades: Trade[] }) {
  const t = useTranslations("AutoMistakes");
  const fmt = useFormat();
  const detected = useAutoMistakes(accountId);
  if (!detected) return null;
  const { kinds } = summarizeAutoMistakes(trades, detected.byTrade);

  return (
    <div data-testid="auto-mistakes-card" className="bg-gray-900/50 border border-white/10 p-5 rounded-lg flex flex-col gap-3">
      <h3 className="text-base font-bold text-white">{t("title")}</h3>
      {kinds.length === 0 ? (
        <p className="text-sm text-emerald-300/90">{t("none")}</p>
      ) : (
        <ul className="divide-y divide-white/5">
          {kinds.map((k) => (
            <li key={k.kind} data-testid={`auto-mistake-${k.kind}`} className="flex items-center justify-between gap-3 py-2">
              <div>
                <p className="text-sm text-gray-200">{t(`name_${k.kind}`)}</p>
                <p className="text-xs text-gray-400">{t("trades", { count: k.count })}</p>
              </div>
              <p className={clsx("text-sm font-bold text-right", k.cost > 0 ? "text-rose-400" : "text-gray-300")}>
                <span className="font-mono">
                  {k.cost > 0 ? fmt.money(-k.cost, { sign: "always" }) : fmt.money(k.netPnl, { sign: "always" })}
                </span>
                <span className="block text-[11px] font-normal text-gray-400">
                  {k.cost > 0 ? t(k.kind === "bigLoss" ? "lost_beyond_1r" : "lost") : t(k.netPnl > 0 ? "still_won" : "no_loss")}
                </span>
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
