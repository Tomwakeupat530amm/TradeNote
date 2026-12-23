/** Browser side: ask the server to evaluate Telegram alerts after a save. Never throws, never shows anything. */
import { supabase } from "@/lib/supabase";

export async function notifyTelegramAlert(accountId: string): Promise<void> {
  try {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) return;
    // RLS: only the caller's own row. No link (or patch 116 missing) -> no request.
    const link = await supabase.from("telegram_links").select("linked_at").maybeSingle();
    if (!link.data?.linked_at) return;
    await fetch("/api/telegram/alert", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ accountId }),
      keepalive: true,
    });
  } catch {
    // Alerts are best effort: saving the trade already succeeded.
  }
}

/** Browser side: move Telegram's active account after a reset when it pointed to the old one. Best effort. */
export async function moveTelegramAccount(fromAccountId: string, toAccountId: string): Promise<void> {
  try {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) return;
    // RLS: only the caller's own row. Skip the request when not linked to the old account.
    const link = await supabase.from("telegram_links").select("account_id, linked_at").maybeSingle();
    if (!link.data || link.data.account_id !== fromAccountId) return;
    await fetch("/api/telegram/connect", {
      method: "PATCH",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ fromAccountId, toAccountId }),
      keepalive: true,
    });
  } catch {
    // Best effort: the reset itself already succeeded.
  }
}
