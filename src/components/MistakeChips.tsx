"use client";

import clsx from "clsx";
import { useTranslations } from "next-intl";
import { useTagTranslation } from "@/hooks/useTagTranslation";
import { UNRATED } from "@/lib/psychology";
import { usePreferenceStore } from "@/store/usePreferenceStore";

interface MistakeChipsProps {
  /** Selected tag; UNRATED = nothing selected. */
  value: string;
  /** Tapping the selected chip again sends UNRATED. */
  onSelect: (mistake: string) => void;
}

/** "Followed the rules" (saved as "None") plus the user's mistake tags. */
export function MistakeChips({ value, onSelect }: MistakeChipsProps) {
  const t = useTranslations("MistakeTagging");
  const tTag = useTagTranslation();
  const tags = usePreferenceStore((s) => s.preferences?.mistakeTags);
  const options = ["None", ...new Set((tags ?? []).filter((m) => m && m !== "None" && m !== UNRATED))];

  return (
    <div role="group" aria-label={t("group_label")} className="flex flex-wrap gap-1.5">
      {options.map((tag) => (
        <button
          key={tag}
          type="button"
          aria-pressed={value === tag}
          // keeps focus where it is (amount field in Quick Log)
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onSelect(value === tag ? UNRATED : tag)}
          className={clsx(
            "px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer",
            value === tag
              ? tag === "None"
                ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                : "bg-orange-500/20 text-orange-300 border-orange-500/40"
              : "bg-white/5 text-gray-400 border-white/10 hover:text-white hover:bg-white/10",
          )}
        >
          {tag === "None" ? t("followed_rules") : tTag(tag)}
        </button>
      ))}
    </div>
  );
}
