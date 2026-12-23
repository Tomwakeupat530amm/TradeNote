"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button, Modal } from "@/components/ui";
import { BULENOX_RESET_FEE, buildBulenoxResetAccount } from "@/lib/bulenoxReset";
import { evaluateHardStop } from "@/lib/hardStop";
import { moveTelegramAccount } from "@/lib/telegram/notify";
import { useAccountStore, type Account } from "@/store/useAccountStore";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { loadHardStopTrades } from "@/store/useTradeStore";

/** Mounted only while open, so the fee starts at the default every time. */
export default function BulenoxResetModal({ account, onClose }: { account: Account; onClose: () => void }) {
  const t = useTranslations("Accounts");
  const c = useTranslations("Common");
  const tHardStop = useTranslations("HardStop");
  const [fee, setFee] = useState(String(BULENOX_RESET_FEE));
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const feeValue = fee.trim() === "" ? NaN : Number(fee);
  const feeValid = Number.isFinite(feeValue) && feeValue >= 0;

  const close = () => {
    if (!busy) onClose();
  };

  const confirm = async () => {
    if (busy || !feeValid) return;
    setBusy(true);
    cancelRef.current?.focus(); // the confirm button gets disabled; keep focus in the dialog
    const { accounts, addAccount, updateAccount } = useAccountStore.getState();
    let created = false;
    try {
      // A reset must not be a way out of a locked Hard Stop day.
      const trades = await loadHardStopTrades([account.id]);
      const { preferences, prefsLoaded } = usePreferenceStore.getState();
      if (trades && evaluateHardStop({ trades, account, tz: preferences?.timezone ?? null, prefsLoaded }).locked) {
        toast.error(tHardStop("configLocked"));
      } else {
        const next = buildBulenoxResetAccount(account, accounts.map((a) => a.name), feeValue);
        // Create first (it also becomes the active account): a failure leaves the old one untouched.
        const added = await addAccount(next);
        created = true;
        const moveTelegram = added ? moveTelegramAccount(account.id, added.id) : Promise.resolve();
        await updateAccount(account.id, { rules: { ...account.rules, archived: true } });
        await moveTelegram;
        toast.success(t("reset.done_toast", { name: next.name }));
      }
    } catch (err) {
      console.error(err);
      // Once created, a retry would add a second account and fee, so say what is left to do.
      toast.error(created ? t("reset.archive_failed", { name: account.name }) : c("failed_save"));
    }
    onClose();
  };

  return (
    <Modal
      open
      onClose={close}
      role="alertdialog"
      size="sm"
      className="break-words"
      hideClose={busy}
      initialFocusRef={cancelRef}
      title={t("reset.title", { name: account.name })}
      description={t("reset.body")}
      footer={
        <>
          <Button ref={cancelRef} onClick={close} aria-disabled={busy}>
            {c("cancel")}
          </Button>
          <Button variant="danger" onClick={() => void confirm()} loading={busy} disabled={!feeValid}>
            {t("reset.confirm")}
          </Button>
        </>
      }
    >
      <label className="flex flex-col gap-1 text-sm text-ink">
        {t("reset.fee_label")}
        <input
          type="number"
          inputMode="decimal"
          min="0"
          step="any"
          value={fee}
          onChange={(e) => setFee(e.target.value)}
          aria-invalid={!feeValid}
          className="rounded-control border border-line bg-surface-2 px-3 py-2 text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        />
        {!feeValid && <span className="text-xs text-red-400">{t("purchase_cost_invalid")}</span>}
      </label>
    </Modal>
  );
}
