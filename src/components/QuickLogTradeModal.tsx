/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useTradeStore, isHistoryReady, SaveTradeError, HardStopError, type TradeSide } from "@/store/useTradeStore";
import { useHardStop } from "@/hooks/useHardStop";
import { HardStopBanner } from "@/components/HardStopBanner";
import { getActiveAccounts, useAccountStore } from "@/store/useAccountStore";
import { formRMultiple, suggestedRiskInput, finiteOrZero, hasConfiguredAccountRisk } from "@/lib/risk";
import { buildNewTrade, signedPnl, type TradeFormError } from "@/lib/tradeForm";
import { preMatchDate } from "@/lib/brokerMatch";
import { buildAccountsRisk, dailyLimitReached, eligibleRiskAccounts } from "@/lib/accountsRisk";
import { dailyProfitTargetAmount, dailyProfitTargetStatus, netPnlOfTradingDay } from "@/lib/hardStop";
import { accountResetOverride, computeConsistency } from "@/lib/propRisk";
import { tradingDayKey } from "@/lib/tradingDay";
import { computeConsistencyGuidance } from "@/lib/dashboardMath";
import { usePayoutStore } from "@/store/usePayoutStore";
import { useTradingDay } from "@/hooks/useTradingDay";
import { useFormat } from "@/lib/useFormat";
import { QuickLogExtraAccounts, type ExtraAmount } from "@/components/QuickLogExtraAccounts";
import { QuickLogRChips } from "@/components/QuickLogRChips";
import { 
  X, Zap, AlertTriangle,
  TrendingUp, TrendingDown, Save, Plus, Upload, Trash2,
  Sparkles, Loader2, Image as ImageIcon, Calculator
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { toast } from "sonner";
import clsx from "clsx";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/routing";
import { processClipboardImage } from "@/lib/imageCompressor";
import { getAssetBadgeStyle } from "@/lib/assetColors";
import { resolveQuickAssets } from "@/lib/quickAssets";
import { sanitizeDraftScreenshot, writeDrawerDraft } from "@/lib/draftScreenshotHolder";
import { useFormOverlayRegistration } from "@/store/useFormOverlayStore";
import { PositionCalculatorModal } from "@/components/PositionCalculatorModal";
import { MistakeChips } from "@/components/MistakeChips";
import { WeeklyRule } from "@/components/WeeklyRule";
import { UNRATED } from "@/lib/psychology";

interface QuickLogTradeModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenDetailedDrawer?: () => void;
}

export function QuickLogTradeModal({ isOpen, onClose, onOpenDetailedDrawer }: QuickLogTradeModalProps) {
  const router = useRouter();
  const t = useTranslations("QuickLog");
  const c = useTranslations("Common");
  const tRisk = useTranslations("Risk");
  const tTrade = useTranslations("Trade");
  const tHardStop = useTranslations("HardStop");
  const tDraft = useTranslations("Draft");
  const { accounts, activeAccountId } = useAccountStore();
  const { trades, addTrade } = useTradeStore();

  const activeAccount = accounts.find((a) => a.id === activeAccountId) || getActiveAccounts(accounts)[0] || accounts[0];
  const accountTrades = useMemo(
    () => trades.filter((tr) => tr.accountId === activeAccount?.id),
    [trades, activeAccount?.id],
  );
  const quickAssets = useMemo(
    () => resolveQuickAssets(activeAccount, accountTrades),
    [activeAccount, accountTrades],
  );
  const defaultAsset = quickAssets[0] ?? "MNQ";
  const hardStop = useHardStop(activeAccount?.id ?? null);
  const askInBalance = preMatchDate(activeAccount) !== null;
  // Room left under the account name; only from complete history and payouts.
  const fmt = useFormat();
  const { tz } = useTradingDay();
  const historyReady = useTradeStore((s) => isHistoryReady(s, activeAccount?.id));
  const payouts = usePayoutStore((s) => s.payouts);
  const payoutsReady = usePayoutStore((s) => s.schemaUnavailable || (s.allPayoutsLoaded && !s.lastError));
  const hasLimits = activeAccount
    ? eligibleRiskAccounts([activeAccount]).length > 0 ||
      (activeAccount.rules?.consistencyPercent ?? 0) > 0 ||
      dailyProfitTargetAmount(activeAccount.rules, activeAccount.initialBalance) !== null
    : false;
  const limitReached = dailyLimitReached(hardStop);
  const roomInfo = useMemo(() => {
    // `hardStop` is a dependency so the 30 s tick also rolls the day over here.
    if (!activeAccount || !historyReady || !payoutsReady || !tz || dailyLimitReached(hardStop)) {
      return {
        base: "",
        consistency: null as { text: string; warn: boolean } | null,
        profitTarget: null as { text: string; reached: boolean } | null,
      };
    }
    const row = buildAccountsRisk({ accounts: [activeAccount], trades: accountTrades, payouts, tz })[0];
    const money = (n: number) => fmt.money(Math.round(n), { decimals: 0 });
    const base = [
      row?.daily && t("room_today", { amount: money(row.daily.left) }),
      row?.drawdown && t("room_drawdown", { amount: money(row.drawdown.left) }),
    ].filter(Boolean).join(" · ");

    const override = accountResetOverride(activeAccount);
    let consistencyNote: { text: string; warn: boolean } | null = null;
    if ((activeAccount.rules?.consistencyPercent ?? 0) > 0) {
      const consistency = computeConsistency(accountTrades, activeAccount, tz, override, payouts);
      const guidance = computeConsistencyGuidance(consistency, accountTrades, tz, override);
      if (guidance.status === "safe" && guidance.safeTodayHeadroom !== null && Number.isFinite(guidance.safeTodayHeadroom)) {
        const headroom = Math.floor(guidance.safeTodayHeadroom);
        consistencyNote =
          headroom > 0
            ? { text: t("room_consistency_safe", { amount: fmt.money(headroom, { decimals: 0, sign: "always" }) }), warn: false }
            : { text: t("room_consistency_cap", { limit: guidance.limit }), warn: true };
      } else if (
        guidance.status === "violated" &&
        guidance.todayProfit > 0 &&
        guidance.totalProfit > 0 &&
        (guidance.todayProfit / guidance.totalProfit) * 100 >= guidance.limit
      ) {
        consistencyNote = { text: t("room_consistency_cap", { limit: guidance.limit }), warn: true };
      }
    }

    let profitTargetNote: { text: string; reached: boolean } | null = null;
    const todayKey = tradingDayKey(new Date(), tz, override);
    const todayPnl = netPnlOfTradingDay(accountTrades, todayKey, tz, override);
    const targetStatus = dailyProfitTargetStatus(todayPnl, activeAccount.rules, activeAccount.initialBalance);
    if (targetStatus) {
      profitTargetNote = targetStatus.reached
        ? { text: t("room_daily_target_hit"), reached: true }
        : {
            text: t("room_daily_target_left", {
              amount: fmt.money(Math.round(targetStatus.remaining), { decimals: 0, sign: "always" }),
            }),
            reached: false,
          };
    }

    return { base, consistency: consistencyNote, profitTarget: profitTargetNote };
  }, [activeAccount, accountTrades, historyReady, payouts, payoutsReady, tz, hardStop, fmt, t]);
  // Register as an open form so the global N hotkey stays a no-op while open.
  useFormOverlayRegistration("quick-log", isOpen);

  // Form State
  const [asset, setAsset] = useState(defaultAsset);
  const [side, setSide] = useState<TradeSide | null>(null);
  const [lotSize, setLotSize] = useState("1");
  const [pnl, setPnl] = useState("0");
  const [pnlSign, setPnlSign] = useState<"+" | "-">("+");
  const [prevAccountId, setPrevAccountId] = useState<string | null>(activeAccount?.id ?? null);
  const [riskBadInput, setRiskBadInput] = useState(false);
  const [riskAmount, setRiskAmount] = useState<string>(() => {
    // P3 D3: account 1R only as a suggestion; blank when the account has no risk configured.
    return suggestedRiskInput(activeAccount);
  });
  const [notes, setNotes] = useState("");
  const [mistake, setMistake] = useState(UNRATED);
  /** Answer to "already in the matched balance?"; null = not answered. */
  const [inBalance, setInBalance] = useState<boolean | null>(null);
  const [screenshot, setScreenshot] = useState<string | null>(null);
  const [compressionRatio, setCompressionRatio] = useState<number | null>(null);
  const [isProcessingImage, setIsProcessingImage] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCalculatorOpen, setIsCalculatorOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pnlInputRef = useRef<HTMLInputElement>(null);

  // Extra accounts for this trade. Not stored: closing the form clears them.
  const [extraIds, setExtraIds] = useState<string[]>([]);
  const [extraAmounts, setExtraAmounts] = useState<Record<string, ExtraAmount>>({});
  /** Accounts already written by a save that partly failed; Save again skips them. */
  const [savedIds, setSavedIds] = useState<string[]>([]);
  const inFlightRef = useRef(false);
  const formSessionRef = useRef(0);
  const otherAccounts = getActiveAccounts(accounts).filter((a) => a.id !== activeAccount?.id);
  const selectedExtras = otherAccounts.filter((a) => extraIds.includes(a.id));

  // Reset trade-specific fields (asset, side, lotSize, riskAmount stay for rapid sequential entry).
  const resetTradeFields = () => {
    setPnl("0");
    setPnlSign("+");
    setNotes("");
    setMistake(UNRATED);
    setInBalance(null);
    setScreenshot(null);
    setCompressionRatio(null);
    setExtraAmounts({});
    setSavedIds([]);
  };

  if (!isOpen && (extraIds.length > 0 || savedIds.length > 0)) {
    // A half-saved trade must not stay in the form: saving it again would duplicate the saved part.
    if (savedIds.length > 0) resetTradeFields();
    setExtraIds([]);
    setExtraAmounts({});
  }

  useEffect(() => {
    if (!isOpen) formSessionRef.current += 1;
  }, [isOpen]);

  // Auto-focus PnL input when modal opens for instant typing
  useEffect(() => {
    if (isOpen) {
      const timer = setTimeout(() => {
        pnlInputRef.current?.focus();
        pnlInputRef.current?.select();
      }, 60);
      return () => clearTimeout(timer);
    }
  }, [isOpen]);

  // Synchronize default risk and default asset when active account switches
  if (activeAccount && activeAccount.id !== prevAccountId) {
    setPrevAccountId(activeAccount.id);
    setRiskAmount(suggestedRiskInput(activeAccount));
    setRiskBadInput(false);
    setAsset(defaultAsset);
    setExtraIds([]);
    setExtraAmounts({});
    setSavedIds([]);
    setInBalance(null);
  }

  const saveAndContinueRef = useRef<() => void>(() => {});

  // Esc key to close; Ctrl/Cmd + Enter to Save & continue
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isCalculatorOpen) return;
      if (e.key === "Escape") {
        onClose();
      } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.altKey && !e.repeat) {
        e.preventDefault();
        saveAndContinueRef.current();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, isCalculatorOpen, onClose]);

  // Core image processor (Ultra-fast WebP compression)
  const processImageFile = useCallback(async (file: File | Blob) => {
    if (!file.type.startsWith("image/")) {
      toast.error(t("invalid_image"));
      return;
    }
    setIsProcessingImage(true);
    try {
      const res = await processClipboardImage(file);
      setScreenshot(res.dataUrl);
      setCompressionRatio(res.ratioPercent);
      if (res.ratioPercent > 0) {
        toast.success(t("clipboard_pasted", { ratio: res.ratioPercent }));
      } else {
        toast.success(t("screenshot_pasted"));
      }
    } catch {
      const reader = new FileReader();
      reader.onload = () => {
        setScreenshot(reader.result as string);
        toast.success(t("screenshot_pasted"));
      };
      reader.readAsDataURL(file);
    } finally {
      setIsProcessingImage(false);
    }
  }, [t]);

  // Paste screenshot support
  useEffect(() => {
    if (!isOpen) return;
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.includes("image")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            processImageFile(file);
            break;
          }
        }
      }
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [isOpen, processImageFile]);

  // Drag & drop handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      processImageFile(files[0]);
    }
  };

  // Live R calculation
  const numericPnl = useMemo(() => signedPnl(pnl, pnlSign) ?? 0, [pnl, pnlSign]);

  // null = no risk set (blank input) -> shown as "no risk set", never a 500 fallback
  const liveRMultiple = useMemo(() => formRMultiple(numericPnl, riskAmount), [numericPnl, riskAmount]);

  // Handle file select
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      processImageFile(file);
    }
  };

  const showFormError = (error: TradeFormError) => {
    if (error === "INVALID_RISK") {
      toast.warning(tRisk("invalidInput"));
      return;
    }
    // INVALID_DATE cannot happen here (Quick Log sends no date: the trade is stamped "now").
    const keys = {
      NO_ACCOUNT: "no_active_account",
      INVALID_ASSET: "invalid_asset",
      INVALID_LOT: "invalid_lot_size",
      INVALID_PNL: "invalid_pnl",
      INVALID_DATE: "invalid_pnl",
      INVALID_COSTS: "invalid_pnl",
    } as const;
    toast.error(t(keys[error]));
  };

  const saveErrorText = (err: unknown) => {
    if (err instanceof HardStopError) return tHardStop("lockedSubmit");
    if (err instanceof SaveTradeError) return tTrade("saveError.failed", { detail: err.detail });
    return c("error");
  };

  const submitTrade = async (keepOpen: boolean) => {
    if (inFlightRef.current) return;
    const values = { asset, side, lotSize, pnl, pnlSign, riskAmount, riskBadInput, notes: notes.trim(), screenshot, mistake };
    const now = new Date();
    const asked = preMatchDate(activeAccount, now) !== null;
    if (asked && inBalance === null) {
      toast.warning(t("match_choose"));
      return;
    }
    // Copies follow the same answer, each against its own account's match.
    const dateFor = (account: typeof activeAccount) => (asked && inBalance && preMatchDate(account, now)) || now;
    const built = buildNewTrade(values, activeAccount?.id, dateFor(activeAccount));
    if (!built.ok) {
      showFormError(built.error);
      return;
    }
    const targets = [{ id: built.value.accountId, name: activeAccount?.name ?? "", input: built.value }];
    for (const account of selectedExtras) {
      const own = extraAmounts[account.id];
      // Risk comes from each account's own settings; a typed risk belongs to the main account only.
      const extra = buildNewTrade(
        { ...values, pnl: own?.pnl || pnl, pnlSign: own?.sign ?? pnlSign, riskAmount: suggestedRiskInput(account), riskBadInput: false },
        account.id,
        dateFor(account),
      );
      if (!extra.ok) {
        showFormError(extra.error);
        return;
      }
      targets.push({ id: account.id, name: account.name, input: extra.value });
    }

    const session = formSessionRef.current;
    const multi = targets.length > 1 || savedIds.length > 0;
    const saved = [...savedIds];
    const failed: string[] = [];
    let failure: unknown;
    inFlightRef.current = true;
    setIsSubmitting(true);
    try {
      // One after another; a failure does not stop the remaining accounts.
      for (const target of targets) {
        if (saved.includes(target.id)) continue;
        try {
          await addTrade(target.input);
          saved.push(target.id);
        } catch (err) {
          failed.push(target.name);
          failure ??= err;
        }
      }
    } finally {
      inFlightRef.current = false;
      setIsSubmitting(false);
    }

    if (failed.length > 0) {
      // Save failed: keep the modal open with every entered value (no reset here).
      toast.error(
        multi ? t("multi_failed", { accounts: failed.join(", "), detail: saveErrorText(failure) }) : saveErrorText(failure),
      );
      if (session === formSessionRef.current) setSavedIds(saved);
      else if (saved.length > 0) resetTradeFields();
      return;
    }

    toast.success(
      multi
        ? t("multi_logged", { asset: built.value.asset, count: saved.length })
        : t("trade_logged_success", { asset: built.value.asset, pnl: built.value.pnl }),
    );
    resetTradeFields();

    if (keepOpen) {
      pnlInputRef.current?.focus();
      setTimeout(() => {
        pnlInputRef.current?.focus();
        pnlInputRef.current?.select();
      }, 0);
    } else {
      onClose();
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    await submitTrade(false);
  };

  const handleSaveAndContinue = async () => {
    await submitTrade(true);
  };

  useEffect(() => {
    saveAndContinueRef.current = () => {
      if (!isSubmitting && !isProcessingImage) {
        void submitTrade(true);
      }
    };
  });

  const handleSwitchToDetailed = () => {
    if (activeAccount) {
      const numericPnl = finiteOrZero(parseFloat(pnl));
      const draftData = {
        asset: asset.toUpperCase().trim(),
        side,
        lotSize: lotSize.trim(),
        pnl: Math.abs(numericPnl).toString(),
        pnlSign: pnlSign,
        riskAmount: riskAmount.trim(),
        notes: notes.trim(),
        // Only inline data: images are persisted (never signed/http/blob URLs).
        screenshot: sanitizeDraftScreenshot(screenshot),
        timestamp: Date.now(),
      };
      const status = writeDrawerDraft(activeAccount.id, draftData);
      // Switch only when the text draft is safely stored; otherwise stay open (nothing is lost).
      if (status === "quota-image-kept-text-failed") {
        toast.error(tDraft("quotaImageKeptTextFailed"));
        return;
      }
      if (status === "failed") {
        toast.error(tDraft("saveFailed"));
        return;
      }
      if (status === "quota-image-kept") {
        toast.info(tDraft("quotaImageKept"));
      }
    }
    onClose();
    if (onOpenDetailedDrawer) {
      onOpenDetailedDrawer();
    } else {
      router.push(`/journal?newTrade=true&asset=${encodeURIComponent(asset.toUpperCase().trim())}`);
    }
  };

  return (
    <>
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 overflow-y-auto">
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/80 backdrop-blur-md"
          />

          {/* Modal Card */}
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 15 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 15 }}
            transition={{ type: "spring", stiffness: 350, damping: 28 }}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={clsx(
              "relative w-full max-w-xl rounded-3xl bg-gray-900 border shadow-2xl overflow-hidden z-10 my-8 transition-all",
              isDragging ? "border-emerald-500 ring-2 ring-emerald-500/40 bg-gray-900/90" : "border-white/10"
            )}
          >
            {/* Drag & Drop Visual Overlay */}
            <AnimatePresence>
              {isDragging && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  className="absolute inset-0 z-30 bg-gray-950/90 backdrop-blur-sm border-2 border-dashed border-emerald-400 flex flex-col items-center justify-center gap-3 p-6 text-center pointer-events-none"
                >
                  <div className="p-4 rounded-2xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 animate-bounce">
                    <Upload className="w-8 h-8" />
                  </div>
                  <div>
                    <p className="text-base font-bold text-white">{t("drop_active")}</p>
                    <p className="text-xs text-emerald-300/80 mt-1">{t("drag_drop_hint")}</p>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Header */}
            <div className="relative px-6 py-5 border-b border-white/10 bg-white/[0.02] flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400">
                  <Zap className="w-5 h-5 fill-emerald-400/20" />
                </div>
                <div>
                  <h3 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
                    {t("modal_title")}
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                      {t("fast_log_badge")}
                    </span>
                  </h3>
                  <p className="text-xs text-gray-400 mt-0.5">
                    {t("account_label")}: <span className="text-white font-semibold">{activeAccount?.name || "Standard"}</span>
                  </p>
                  {/* Height is kept while empty so the amount field does not move when data arrives. */}
                  {hasLimits && (
                    <p className="min-h-4 text-[11px] text-gray-400" data-testid="quicklog-room-left">
                      {roomInfo.base}
                      {roomInfo.consistency && (
                        <>
                          {roomInfo.base ? " · " : ""}
                          <span
                            data-testid="quicklog-consistency-room"
                            className={roomInfo.consistency.warn ? "text-amber-400 font-medium" : undefined}
                          >
                            {roomInfo.consistency.text}
                          </span>
                        </>
                      )}
                      {roomInfo.profitTarget && (
                        <>
                          {roomInfo.base || roomInfo.consistency ? " · " : ""}
                          <span
                            data-testid="quicklog-daily-target"
                            className={roomInfo.profitTarget.reached ? "text-emerald-400 font-medium" : undefined}
                          >
                            {roomInfo.profitTarget.text}
                          </span>
                        </>
                      )}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setIsCalculatorOpen(true)}
                  aria-label={t("open_calculator")}
                  title={t("open_calculator")}
                  data-testid="quicklog-open-calculator"
                  className="p-2 rounded-lg text-gray-400 hover:text-emerald-300 hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <Calculator className="w-4 h-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="p-2 rounded-xl text-gray-400 hover:text-white hover:bg-white/10 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Form Body */}
            <form onSubmit={handleSubmit} className="p-6 space-y-5">
              <WeeklyRule accountId={activeAccount?.id} compact />
              <HardStopBanner state={hardStop} />
              {!hardStop.locked && hardStop.tradeCountExceeded && hardStop.maxTradesPerDay !== null && (
                <div
                  role="alert"
                  data-testid="max-trades-warning-banner"
                  className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-3.5 py-2.5 flex items-start gap-2.5 text-amber-200"
                >
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5 text-xs">
                    <p className="font-bold text-amber-300">
                      {tHardStop("maxTradesWarnTitle", { count: hardStop.tradesTodayCount, max: hardStop.maxTradesPerDay })}
                    </p>
                    <p className="text-amber-200/80">
                      {tHardStop("maxTradesWarnBody", { count: hardStop.tradesTodayCount, max: hardStop.maxTradesPerDay })}
                    </p>
                  </div>
                </div>
              )}
              {/* Asset Selector & Quick Chips */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <label className="block text-xs font-semibold text-gray-300 uppercase tracking-wider">
                    {t("asset_label")}
                  </label>
                  <div className="flex items-center gap-1" role="group" aria-label={t("side_label")}>
                    {([null, "Long", "Short"] as const).map((opt) => {
                      const active = side === opt;
                      return (
                        <button
                          key={opt ?? "none"}
                          type="button"
                          onClick={() => setSide(opt)}
                          className={clsx(
                            "px-2 py-0.5 rounded-md text-xs font-semibold transition-colors border",
                            active
                              ? opt === "Long"
                                ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                                : opt === "Short"
                                  ? "bg-rose-500/20 text-rose-300 border-rose-500/40"
                                  : "bg-white/15 text-white border-white/25"
                              : "bg-white/5 text-gray-400 border-white/5 hover:text-white hover:bg-white/10"
                          )}
                        >
                          {opt === "Long" ? t("side_long") : opt === "Short" ? t("side_short") : t("side_none")}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    required
                    value={asset}
                    onChange={(e) => setAsset(e.target.value.toUpperCase())}
                    placeholder="MNQ, XAUUSD..."
                    className="w-36 rounded-xl bg-gray-950/80 border border-white/10 px-3.5 py-2 text-sm font-bold font-mono text-white focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500 uppercase"
                  />
                  <div className="flex flex-wrap items-center gap-1.5 overflow-x-auto py-1">
                    {quickAssets.map((item) => {
                      const style = getAssetBadgeStyle(item);
                      const isSelected = asset === item;
                      return (
                        <button
                          key={item}
                          type="button"
                          onClick={() => setAsset(item)}
                          className={clsx(
                            "px-2.5 py-1.5 rounded-lg text-xs font-mono font-semibold transition-all border active:scale-[0.96]",
                            isSelected
                              ? clsx(style.bg, style.text, style.border, "shadow-sm ring-1 ring-white/20")
                              : "bg-white/5 text-gray-400 border-white/5 hover:text-white hover:bg-white/10"
                          )}
                        >
                          <span className="flex items-center gap-1.5">
                            <span className={clsx("w-1.5 h-1.5 rounded-full shrink-0", isSelected ? style.dot : "bg-gray-500")} />
                            {item}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* PnL & Sign Toggle */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="block text-xs font-semibold text-gray-300 uppercase tracking-wider">
                      {t("pnl_label")} ($)
                    </label>
                    <div className="flex items-center bg-gray-950 rounded-lg p-0.5 border border-white/10">
                      <button
                        type="button"
                        onClick={() => setPnlSign("+")}
                        className={clsx(
                          "px-2.5 py-1 rounded text-xs font-bold transition-all flex items-center gap-1 active:scale-[0.96]",
                          pnlSign === "+" ? "bg-emerald-600 text-white shadow-xs" : "text-gray-400 hover:text-white"
                        )}
                      >
                        <TrendingUp className="w-3 h-3" />
                        {t("win_btn")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPnlSign("-")}
                        className={clsx(
                          "px-2.5 py-1 rounded text-xs font-bold transition-all flex items-center gap-1 active:scale-[0.96]",
                          pnlSign === "-" ? "bg-rose-600 text-white shadow-xs" : "text-gray-400 hover:text-white"
                        )}
                      >
                        <TrendingDown className="w-3 h-3" />
                        {t("loss_btn")}
                      </button>
                    </div>
                  </div>
                  <div className="relative">
                    <span className={clsx(
                      "absolute inset-y-0 left-0 pl-3.5 flex items-center text-base font-bold select-none",
                      pnlSign === "+" ? "text-emerald-400" : "text-rose-400"
                    )}>
                      {pnlSign === "+" ? "+$" : "-$"}
                    </span>
                    <input
                      ref={pnlInputRef}
                      type="number"
                      step="any"
                      required
                      value={pnl}
                      onKeyDown={(e) => {
                        if (e.key === "-") {
                          e.preventDefault();
                          setPnlSign("-");
                        } else if (e.key === "+") {
                          e.preventDefault();
                          setPnlSign("+");
                        }
                      }}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val.includes("-")) {
                          setPnlSign("-");
                          setPnl(val.replace(/-/g, ""));
                        } else if (val.includes("+")) {
                          setPnlSign("+");
                          setPnl(val.replace(/\+/g, ""));
                        } else {
                          setPnl(val);
                        }
                      }}
                      placeholder="0.00"
                      className="w-full rounded-xl bg-gray-950/80 border border-white/10 pl-10 pr-4 py-2.5 text-lg font-bold font-mono tabular-nums text-white focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 transition-all"
                    />
                  </div>
                  {/* R display: prominent, live, next to PnL */}
                  <div className="mt-2 flex items-center gap-2">
                    {liveRMultiple != null ? (
                      <span className={clsx(
                        "text-2xl font-black font-mono tabular-nums tracking-tight",
                        liveRMultiple > 0 ? "text-emerald-400" : liveRMultiple < 0 ? "text-rose-400" : "text-gray-300"
                      )}>
                        {liveRMultiple >= 0 ? `+${liveRMultiple}R` : `${liveRMultiple}R`}
                      </span>
                    ) : !hasConfiguredAccountRisk(activeAccount) && riskAmount === "" ? (
                      <span className="text-xs text-amber-400/80">{t("set_risk_prompt")}</span>
                    ) : (
                      <span className="text-xs text-gray-500">{tRisk("noRiskSet")}</span>
                    )}
                    <QuickLogRChips riskInput={riskAmount} onPick={(value, sign) => { setPnl(value); setPnlSign(sign); }} />
                  </div>
                </div>

                {/* Lot Size & Risk Amount */}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-semibold text-gray-300 uppercase tracking-wider mb-2">
                      {t("lot_size_label")}
                    </label>
                    <input
                      type="number"
                      step="any"
                      required
                      value={lotSize}
                      onChange={(e) => setLotSize(e.target.value)}
                      placeholder="1"
                      className="w-full rounded-xl bg-gray-950/80 border border-white/10 px-3.5 py-2.5 text-sm font-bold font-mono tabular-nums text-white focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-gray-300 uppercase tracking-wider mb-2">
                      {t("risk_label")}
                    </label>
                    <input
                      type="number"
                      step="any"
                      value={riskAmount}
                      onChange={(e) => { setRiskAmount(e.target.value); setRiskBadInput(e.target.validity.badInput); }}
                      placeholder={tRisk("noRiskSet")}
                      className="w-full rounded-xl bg-gray-950/80 border border-white/10 px-3.5 py-2.5 text-sm font-bold font-mono tabular-nums text-white focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  </div>
                </div>
              </div>

              {otherAccounts.length > 0 && (
                <QuickLogExtraAccounts
                  accounts={otherAccounts}
                  selectedIds={extraIds}
                  savedIds={savedIds}
                  amounts={extraAmounts}
                  mainPnl={pnl}
                  mainSign={pnlSign}
                  onToggle={(id) => setExtraIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]))}
                  onAmountChange={(id, patch) => setExtraAmounts((all) => ({ ...all, [id]: { ...all[id], ...patch } }))}
                />
              )}
              {savedIds.length > 0 && (
                <p role="status" className="text-xs text-amber-300" data-testid="quicklog-partial-note">
                  {t("multi_retry_note", {
                    accounts: accounts.filter((a) => savedIds.includes(a.id)).map((a) => a.name).join(", "),
                  })}
                </p>
              )}

              {askInBalance && (
                <fieldset className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3">
                  <legend className="px-1 text-xs font-semibold text-amber-200">{t("match_question")}</legend>
                  <div className="grid grid-cols-2 gap-2">
                    {[false, true].map((value) => (
                      <button
                        key={String(value)}
                        type="button"
                        aria-pressed={inBalance === value}
                        onClick={() => setInBalance(value)}
                        className={clsx(
                          "rounded-xl border px-3 py-2 text-xs font-semibold transition-colors",
                          inBalance === value
                            ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                            : "border-white/10 bg-gray-950/80 text-gray-300 hover:border-white/30",
                        )}
                      >
                        {t(value ? "match_included" : "match_new")}
                      </button>
                    ))}
                  </div>
                </fieldset>
              )}

              {/* Optional 1-tap mistake tag; nothing selected = Unrated */}
              <MistakeChips value={mistake} onSelect={setMistake} />

              {/* Notes & Screenshot Paste */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="block text-xs font-semibold text-gray-300 uppercase tracking-wider">
                    {t("notes_label")}
                  </label>
                  <span className="text-[10px] text-gray-400 font-mono bg-white/5 px-2 py-0.5 rounded border border-white/5">
                    {t("paste_screenshot_hint")}
                  </span>
                </div>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={t("notes_placeholder")}
                  className="w-full rounded-xl bg-gray-950/80 border border-white/10 px-3.5 py-2 text-sm text-white placeholder-gray-500 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                />
              </div>

              {/* Screenshot Processing Loading State */}
              {isProcessingImage && (
                <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center gap-3 text-emerald-300 text-xs font-semibold animate-pulse">
                  <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
                  <span>{t("processing_image")}</span>
                </div>
              )}

              {/* Screenshot Preview & Optimization Badge */}
              {screenshot && !isProcessingImage ? (
                <div className="relative rounded-2xl overflow-hidden border border-white/10 bg-gray-950 p-2 group">
                  <img
                    src={screenshot}
                    alt={t("screenshotAlt")}
                    className="max-h-40 w-full object-cover rounded-xl"
                  />
                  
                  {/* Floating Optimization Badge */}
                  <div className="absolute top-4 left-4 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/75 backdrop-blur-md border border-emerald-500/40 text-[11px] font-mono font-bold text-emerald-300 shadow-lg">
                    <Sparkles className="w-3 h-3 text-emerald-400" />
                    <span>
                      {compressionRatio && compressionRatio > 0
                        ? `WebP -${compressionRatio}%`
                        : t("paste_badge")}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setScreenshot(null);
                      setCompressionRatio(null);
                    }}
                    className="absolute top-4 right-4 p-1.5 bg-black/70 hover:bg-rose-600 text-white rounded-lg transition-colors shadow-md"
                    title={c("delete") || "Delete"}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ) : !isProcessingImage ? (
                <div
                  onClick={() => fileInputRef.current?.click()}
                  className="rounded-xl border border-dashed border-white/15 bg-white/[0.02] hover:bg-white/[0.04] p-3 text-center cursor-pointer transition-colors group"
                >
                  <div className="flex items-center justify-center gap-2 text-xs text-gray-400 group-hover:text-gray-300">
                    <ImageIcon className="w-4 h-4 text-gray-500 group-hover:text-emerald-400 transition-colors" />
                    <span>{t("drag_drop_hint")}</span>
                  </div>
                </div>
              ) : null}

              {/* Actions Footer */}
              <div className="pt-3 flex flex-wrap items-center justify-between gap-3 border-t border-white/10">
                <div className="flex items-center gap-2">
                  <input
                    type="file"
                    ref={fileInputRef}
                    accept="image/*"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-gray-400 hover:text-white bg-white/5 hover:bg-white/10 rounded-xl transition-colors border border-white/5"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>{screenshot ? t("change_image") : t("upload_image")}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleSwitchToDetailed}
                    disabled={savedIds.length > 0}
                    className="disabled:opacity-50 text-xs text-emerald-400/90 hover:text-emerald-300 hover:underline flex items-center gap-1 px-2 py-1.5 transition-colors font-medium cursor-pointer"
                  >
                    <span>{t("open_detailed_drawer")}</span>
                  </button>
                </div>

                {limitReached && (
                  <p className="w-full text-right text-[11px] text-rose-300" data-testid="after-limit-note">
                    {tHardStop("afterLimitNote")}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2 ml-auto">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-3.5 py-2 text-xs font-semibold text-gray-400 hover:text-white bg-white/5 hover:bg-white/10 rounded-xl transition-all active:scale-[0.97] cursor-pointer"
                  >
                    {c("cancel")}
                  </button>
                  <button
                    type="button"
                    data-testid="quicklog-save-and-continue"
                    aria-keyshortcuts="Control+Enter Meta+Enter"
                    title={t("save_and_continue_hint")}
                    onClick={handleSaveAndContinue}
                    disabled={isSubmitting || isProcessingImage}
                    className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-emerald-300 hover:text-white bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 rounded-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.97] cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{isSubmitting ? c("saving") : t("save_and_continue_btn")}</span>
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmitting || isProcessingImage}
                    className="flex items-center gap-2 px-4 py-2 text-xs font-bold text-white bg-gradient-to-r from-emerald-600 to-green-600 hover:from-emerald-500 hover:to-green-500 rounded-xl transition-all shadow-md shadow-emerald-500/20 disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.97] cursor-pointer whitespace-nowrap"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{isSubmitting ? c("saving") : t("save_trade_btn")}</span>
                  </button>
                </div>
              </div>
            </form>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
    <PositionCalculatorModal
      isOpen={isCalculatorOpen}
      onClose={() => setIsCalculatorOpen(false)}
      onApplySize={({ size, riskDollar }) => {
        setLotSize(String(size));
        if (riskDollar > 0) {
          setRiskAmount(String(riskDollar));
          setRiskBadInput(false);
        }
      }}
    />
    </>
  );
}
