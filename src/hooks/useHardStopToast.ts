"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import type { HardStopEvaluation } from "@/lib/hardStop";

// shortcut: memory only, so a page reload shows today's warning again; persist if that gets noisy.
const shown = new Set<string>();

/** Daily-loss warning/breach toast for an enforced Hard Stop; once per account, trading day and level. */
export function useHardStopToast(accountId: string | null, evaluation: HardStopEvaluation, prefsLoaded: boolean) {
  const t = useTranslations("HardStop");
  const { enforced, state, dayKey, pct } = evaluation;

  useEffect(() => {
    // Before preferences load the trading day comes from a fallback timezone.
    if (!prefsLoaded || !accountId || !enforced || state === "ok") return;
    const key = `${accountId}:${dayKey}:${state}`;
    if (shown.has(key)) return;
    shown.add(key);
    if (state === "breach") toast.error(t("toastBreach"), { duration: 10_000 });
    else toast.warning(t("toastWarn", { pct: Math.floor(pct) }), { duration: 10_000 });
  }, [accountId, prefsLoaded, enforced, state, dayKey, pct, t]);
}
