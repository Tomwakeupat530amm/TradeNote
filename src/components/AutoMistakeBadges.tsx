"use client";

import { useTranslations } from "next-intl";
import type { AutoMistakeKind } from "@/lib/autoMistakes";

const MAX_BADGES = 2;

export function AutoMistakeBadges({ kinds }: { kinds: AutoMistakeKind[] | undefined }) {
  const t = useTranslations("AutoMistakes");
  if (!kinds?.length) return null;
  const badge = "inline-flex items-center rounded-md bg-white/5 border border-white/10 px-1.5 py-0.5 text-[10px] font-medium text-gray-300";
  return (
    <>
      {kinds.slice(0, MAX_BADGES).map((kind) => (
        <span key={kind} title={t(`name_${kind}`)} className={badge}>
          {t(`badge_${kind}`)}
        </span>
      ))}
      {kinds.length > MAX_BADGES && <span className={badge}>+{kinds.length - MAX_BADGES}</span>}
    </>
  );
}
