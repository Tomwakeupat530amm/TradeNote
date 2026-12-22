"use client";

/** Settings card. Hidden until the server says the bot is configured. */
import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Send } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import { useAccountStore } from "@/store/useAccountStore";

type Status = { linked: boolean; accountId: string | null; problem?: "service_key" | "table" | "bot_token" };

async function call(path: string, method: "GET" | "POST", body?: Record<string, unknown>) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) return null;
  const res = await fetch(`/api/telegram/${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return res.ok ? res.json() : null;
}

/** One status read, shared by the Settings tab list and the card. `null`: not configured or not read yet. */
export function useTelegramStatus() {
  const [status, setStatus] = useState<Status | null>(null);

  const refresh = useCallback(() => {
    call("connect", "GET").then(setStatus).catch(() => setStatus(null));
  }, []);

  // Coming back from Telegram re-reads the status.
  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);

  return { status, setStatus };
}

export default function TelegramCard({ telegram: { status, setStatus } }: { telegram: ReturnType<typeof useTelegramStatus> }) {
  const t = useTranslations("Telegram");
  const locale = useLocale();
  const { accounts, activeAccountId } = useAccountStore();
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);

  if (!status) return null;

  const connect = async () => {
    setBusy(true);
    // Opened before the request, or mobile browsers block it as a popup.
    const tab = window.open("", "_blank");
    try {
      const res = await call("connect", "POST", { accountId: activeAccountId, locale });
      if (!res?.url) throw new Error("connect failed");
      if (tab) {
        tab.opener = null;
        tab.location.href = res.url;
      } else window.location.assign(res.url);
      setWaiting(true);
    } catch {
      tab?.close();
      toast.error(t("error"));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    try {
      if (!(await call("disconnect", "POST"))) throw new Error("disconnect failed");
      setStatus({ linked: false, accountId: null });
      setWaiting(false);
    } catch {
      toast.error(t("error"));
    } finally {
      setBusy(false);
    }
  };

  // The bot falls back to the first account by name when the chosen one is gone or archived.
  const usable = accounts.filter((a) => a.rules?.archived !== true);
  const target = usable.find((a) => a.id === status.accountId) ?? [...usable].sort((a, b) => a.name.localeCompare(b.name))[0];

  return (
    <section data-testid="telegram-card" className="bg-gray-900 rounded-2xl border border-gray-800 p-6 sm:p-8 space-y-4">
      <div>
        <h3 className="text-lg font-semibold text-white">{t("title")}</h3>
        <p className="text-sm text-gray-400 mt-1">{t("desc")}</p>
      </div>
      {status.problem ? (
        <p className="text-sm text-gray-300">{t(`problem_${status.problem}`)}</p>
      ) : (
        <>
          {status.linked && <p className="text-sm text-gray-300">{t("connected", { account: target?.name ?? t("no_account") })}</p>}
          {!status.linked && waiting && <p className="text-sm text-gray-300">{t("hint")}</p>}
          <button
            type="button"
            onClick={status.linked ? disconnect : connect}
            disabled={busy}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white/10 text-white text-sm hover:bg-white/20 disabled:opacity-50"
          >
            <Send className="w-4 h-4" /> {status.linked ? t("disconnect") : t("connect")}
          </button>
          {!status.linked && <p className="text-xs text-gray-500">{t("connect_note")}</p>}
        </>
      )}
    </section>
  );
}
