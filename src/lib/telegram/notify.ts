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
