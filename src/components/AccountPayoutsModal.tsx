"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Trash2, Plus, AlertTriangle, Wallet } from "lucide-react";
import { toast } from "sonner";
import type { Account } from "@/store/useAccountStore";
import { usePayoutStore, PayoutValidationError } from "@/store/usePayoutStore";
import { useTradingDay } from "@/hooks/useTradingDay";
import { useFormat } from "@/lib/useFormat";
import { payoutSplit } from "@/lib/payoutRules";
import { sumPayoutsByAccount } from "@/lib/propCashflow";
import { Button, Modal } from "@/components/ui";

export interface AccountPayoutsModalProps {
  open: boolean;
  onClose: () => void;
  account: Account;
}

function defaultDateTimeLocal(): string {
  const now = new Date();
  const offsetMs = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offsetMs).toISOString().slice(0, 16);
}

export function AccountPayoutsModal({ open, onClose, account }: AccountPayoutsModalProps) {
  const t = useTranslations("Payouts");
  const fmt = useFormat();
  const tradingDay = useTradingDay();
  const displayTz = tradingDay.tz || "UTC";

  const { payouts, isLoading, schemaUnavailable, addPayout, deletePayout } = usePayoutStore();
  const accountPayouts = payouts.filter((p) => p.accountId === account.id);
  const totalWithdrawn = accountPayouts.reduce((sum, p) => sum + p.amount, 0);

  const [amount, setAmount] = useState("");
  const [date, setDate] = useState<string>(() => defaultDateTimeLocal());
  const [note, setNote] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const split = payoutSplit(account);
  const totalReceived = sumPayoutsByAccount([account], accountPayouts)[account.id] ?? 0;
  const isBulenox = account.rules?.payoutProgram?.startsWith("bulenox") ?? false;

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      toast.error(t("invalid_amount"));
      return;
    }
    const parsedDate = date ? new Date(date) : new Date();
    if (Number.isNaN(parsedDate.getTime())) {
      toast.error(t("invalid_date"));
      return;
    }

    setIsSaving(true);
    try {
      await addPayout({
        accountId: account.id,
        amount: numericAmount,
        date: parsedDate.toISOString(),
        note: note.trim() || undefined,
      });
      toast.success(t("toast_added"));
      setAmount("");
      setDate(defaultDateTimeLocal());
      setNote("");
    } catch (err) {
      if (err instanceof PayoutValidationError) {
        toast.error(err.code === "INVALID_DATE" ? t("invalid_date") : t("invalid_amount"));
      } else {
        toast.error(t("toast_add_failed"));
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    try {
      await deletePayout(id);
      toast.success(t("toast_deleted"));
    } catch {
      toast.error(t("toast_delete_failed"));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      title={t("modal_title")}
      description={t("modal_subtitle", { account: account.name })}
      footer={
        <Button onClick={onClose}>
          {t("close")}
        </Button>
      }
    >
      <div className="space-y-5">
        {schemaUnavailable && (
          <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" aria-hidden="true" />
            <span>{t("schema_unavailable")}</span>
          </div>
        )}

        <div className="flex items-center justify-between rounded-lg border border-white/10 bg-white/5 px-4 py-3">
          <div className="flex items-center gap-2 text-sm text-gray-300">
            <Wallet className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            <span>{t("total_withdrawn")}</span>
          </div>
          <div className="text-right">
            <span className="font-mono text-base font-bold text-emerald-400">
              {fmt.money(totalWithdrawn)}
            </span>
            {split !== null && totalWithdrawn > 0 && (
              <p className="text-xs text-gray-400">
                {t("you_receive", { amount: fmt.money(totalReceived) })}
              </p>
            )}
          </div>
        </div>

        <form onSubmit={handleAdd} className="space-y-3 rounded-lg border border-white/10 bg-gray-950/60 p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="payout-amount" className="block text-xs font-medium text-gray-300 mb-1">
                {t("amount_label")}
              </label>
              <input
                id="payout-amount"
                type="number"
                step="0.01"
                min="0.01"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="1000"
                className="block w-full rounded-md border-0 bg-white/5 px-3 py-1.5 text-sm text-white ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-emerald-500 font-mono"
              />
              {split !== null && Number(amount) > 0 && (
                <p className="mt-1 text-xs text-gray-400">
                  {t("you_receive", { amount: fmt.money((Number(amount) * split) / 100) })}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="payout-date" className="block text-xs font-medium text-gray-300 mb-1">
                {t(isBulenox ? "date_label_paid" : "date_label")}
              </label>
              <input
                id="payout-date"
                type="datetime-local"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                aria-describedby={isBulenox ? "payout-date-hint" : undefined}
                className="block w-full rounded-md border-0 bg-white/5 px-3 py-1.5 text-sm text-white ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-emerald-500"
              />
              {isBulenox && (
                <p id="payout-date-hint" className="mt-1 text-xs text-gray-400">
                  {t("date_hint_paid")}
                </p>
              )}
            </div>
          </div>

          <div>
            <label htmlFor="payout-note" className="block text-xs font-medium text-gray-300 mb-1">
              {t("note_label")}
            </label>
            <input
              id="payout-note"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t("note_placeholder")}
              className="block w-full rounded-md border-0 bg-white/5 px-3 py-1.5 text-sm text-white ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-emerald-500"
            />
          </div>

          <div className="flex justify-end">
            <Button
              type="submit"
              variant="primary"
              loading={isSaving}
              disabled={schemaUnavailable}
            >
              <Plus className="h-4 w-4 mr-1" aria-hidden="true" />
              {t("add_button")}
            </Button>
          </div>
        </form>

        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
            {t("history_title")} ({accountPayouts.length})
          </h3>

          {isLoading ? (
            <p className="py-6 text-center text-xs text-gray-400">{t("loading")}</p>
          ) : accountPayouts.length === 0 ? (
            <p className="rounded-lg border border-dashed border-white/10 py-6 text-center text-xs text-gray-500">
              {t("empty_history")}
            </p>
          ) : (
            <ul className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {accountPayouts.map((p) => (
                <li
                  key={p.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-white/5 px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-bold text-emerald-400">
                        {fmt.money(p.amount)}
                      </span>
                      <span className="text-xs text-gray-400">
                        {fmt.dateTime(p.date, displayTz)}
                      </span>
                    </div>
                    {p.note && (
                      <p className="mt-0.5 truncate text-xs text-gray-400">{p.note}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDelete(p.id)}
                    disabled={deletingId === p.id}
                    aria-label={t("delete_payout")}
                    title={t("delete_payout")}
                    className="shrink-0 rounded-md p-1.5 text-gray-400 hover:bg-rose-500/15 hover:text-rose-400 disabled:opacity-50"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Modal>
  );
}
