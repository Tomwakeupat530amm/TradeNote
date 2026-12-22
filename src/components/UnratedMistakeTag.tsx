"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { MistakeChips } from "@/components/MistakeChips";
import { UNRATED } from "@/lib/psychology";
import { useTradeStore, type Trade } from "@/store/useTradeStore";

/** "Tag mistake" on a trade nobody has rated yet; one more tap saves (allowed on a locked day). */
export function UnratedMistakeTag({ trade }: { trade: Trade }) {
  const t = useTranslations("MistakeTagging");
  const c = useTranslations("Common");
  const updateTrade = useTradeStore((s) => s.updateTrade);
  const [open, setOpen] = useState(false);
  const mistake = trade.mistake?.trim();
  if (mistake && mistake !== UNRATED) return null;

  const save = async (tag: string) => {
    setOpen(false);
    if (tag === UNRATED) return;
    try {
      await updateTrade(trade.id, { mistake: tag });
    } catch {
      toast.error(c("error"));
    }
  };

  return (
    // the journal row opens details on click: taps here must not bubble to it
    <span className="inline-flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        aria-expanded={open}
        data-testid={`tag-mistake-${trade.id}`}
        onClick={() => setOpen(!open)}
        className="rounded-md border border-dashed border-white/20 px-2 py-0.5 text-[11px] font-medium text-gray-400 hover:text-white hover:border-white/40 cursor-pointer"
      >
        {t("tag_btn")}
      </button>
      {open && <MistakeChips value={UNRATED} onSelect={(tag) => void save(tag)} />}
    </span>
  );
}
