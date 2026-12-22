"use client";

import { useTranslations } from "next-intl";
import { toPositiveNumber } from "@/lib/risk";

const MULTIPLES = [-1, 1, 2, 3];

/** One tap fills a usual result: a multiple of the risk in the form. */
export function QuickLogRChips({
  riskInput,
  onPick,
}: {
  riskInput: string;
  onPick: (amount: string, sign: "+" | "-") => void;
}) {
  const t = useTranslations("QuickLog");
  const risk = toPositiveNumber(riskInput);
  if (risk === null) return null;
  return (
    <div className="ml-auto flex shrink-0 gap-1">
      {MULTIPLES.map((m) => {
        const label = `${m > 0 ? "+" : ""}${m}R`;
        return (
          <button
            key={m}
            type="button"
            aria-label={t("fill_r", { value: label })}
            onClick={() => onPick(String(Number((risk * Math.abs(m)).toFixed(2))), m > 0 ? "+" : "-")}
            className="px-2 py-1 rounded-lg text-xs font-mono font-semibold border border-white/5 bg-white/5 text-gray-400 hover:text-white hover:bg-white/10 transition-all active:scale-[0.96]"
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
