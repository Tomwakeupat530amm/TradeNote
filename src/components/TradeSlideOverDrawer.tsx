/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { 
  X, Zap, Calendar, Clock, Star,
  TrendingUp, Upload, Trash2, AlertCircle, AlertTriangle,
  Sparkles, Loader2, Image as ImageIcon, ChevronDown
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { toast } from "sonner";
import clsx from "clsx";
import { useTranslations } from "next-intl";

import { useTradeStore, Trade, TradeSide, EmotionTag, MistakeTag, SaveTradeError, HardStopError } from "@/store/useTradeStore";
import { useHardStop } from "@/hooks/useHardStop";
import { HardStopBanner } from "@/components/HardStopBanner";
import { UNRATED } from "@/lib/psychology";
import { formRMultiple, suggestedRiskInput } from "@/lib/risk";
import { buildNewTrade, buildTradeUpdate, computeNetPnlFromCosts, resultOfPnl, signedPnl, toDateTimeInput, type TradeFormError } from "@/lib/tradeForm";
import { useFormat } from "@/lib/useFormat";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { useAccountStore } from "@/store/useAccountStore";
import { detectSession, SESSIONS } from "@/lib/sessionUtils";
import { resolveQuickAssets } from "@/lib/quickAssets";
import { useTagTranslation } from "@/hooks/useTagTranslation";
import { processClipboardImage } from "@/lib/imageCompressor";
import { useSignedUrl } from "@/hooks/useSignedUrl";
import { sanitizeDraftScreenshot, getHeldScreenshot, writeDrawerDraft, clearDrawerDraft, removeDraftScreenshot } from "@/lib/draftScreenshotHolder";
import { useFormOverlayRegistration } from "@/store/useFormOverlayStore";

interface TradeSlideOverDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved: () => void;
  tradeToEdit?: Trade | null;
  initialData?: Partial<Trade>;
}

const DEFAULT_EMOTIONS: EmotionTag[] = ["Calm", "FOMO", "Greedy", "Fearful", "Revenge", "Confident", "Hesitant"];
const DEFAULT_MISTAKES: MistakeTag[] = ["None", "Moved SL", "Early Entry", "Late Entry", "Overleveraged", "Forced Trade", "Chasing", "Early Exit"];
const COMMON_CONFLUENCES = ["Key Level S/R", "VWAP", "Fair Value Gap", "Liquidity Sweep", "Trendline Break", "EMA 20/50", "Session Open"];

/** Defaults, the user's own tags and the form's current value(s), so no saved value disappears from the picker. */
const merged = (...lists: (string | undefined)[][]): string[] =>
  Array.from(new Set(lists.flat().filter((v): v is string => !!v && v !== UNRATED)));

export function TradeSlideOverDrawer({
  isOpen,
  onClose,
  onSaved,
  tradeToEdit,
  initialData
}: TradeSlideOverDrawerProps) {
  const t = useTranslations("SlideOverDrawer");
  const tDraft = useTranslations("Draft");
  const c = useTranslations("Common");
  const tRisk = useTranslations("Risk");
  const tTrade = useTranslations("Trade");
  const tHardStop = useTranslations("HardStop");
  const tPsych = useTranslations("Psych");
  const tTag = useTagTranslation();
  const fmt = useFormat();

  const { accounts, activeAccountId } = useAccountStore();
  const { trades, addTrade, updateTrade } = useTradeStore();
  const { preferences } = usePreferenceStore();

  const activeAccount = accounts.find((a) => a.id === activeAccountId) || accounts[0];
  const drawerAccount = accounts.find((a) => a.id === (tradeToEdit?.accountId ?? activeAccount?.id)) || activeAccount;
  const accountTrades = useMemo(
    () => trades.filter((tr) => tr.accountId === drawerAccount?.id),
    [trades, drawerAccount?.id],
  );
  const quickAssets = useMemo(
    () => resolveQuickAssets(drawerAccount, accountTrades),
    [drawerAccount, accountTrades],
  );
  const defaultAsset = quickAssets[0] ?? "MNQ";
  const hardStop = useHardStop(tradeToEdit?.accountId ?? activeAccount?.id ?? null);
  // Locked day: a new trade is blocked; an edit of a trade of the locked day sends only the allow-list.
  const editRestricted = tradeToEdit ? hardStop.isLockedDay(tradeToEdit.date) : false;
  // P3 D3: the account 1R is only a SUGGESTION for the input ("" when the account has no risk configured).
  const riskSuggestion = useMemo(() => suggestedRiskInput(activeAccount), [activeAccount]);

  // Tab State
  const [activeTab, setActiveTab] = useState<"execution" | "psychology">("execution");

  // Form Fields
  const [asset, setAsset] = useState(defaultAsset);
  const [side, setSide] = useState<TradeSide | null>(null);
  const [lotSize, setLotSize] = useState("1");
  const [pnl, setPnl] = useState("0");
  const [pnlSign, setPnlSign] = useState<"+" | "-">("+");
  const [grossPnl, setGrossPnl] = useState("");
  const [fee, setFee] = useState("");
  const [funding, setFunding] = useState("");
  const [showCostBreakdown, setShowCostBreakdown] = useState(false);
  const [riskAmount, setRiskAmount] = useState(() => riskSuggestion);
  const [riskBadInput, setRiskBadInput] = useState(false);
  const [tradeDate, setTradeDate] = useState(() => toDateTimeInput(new Date()));
  const [session, setSession] = useState<string>("New York");
  const [setup, setSetup] = useState<string>(UNRATED);
  const [confluences, setConfluences] = useState<string[]>([]);
  const [emotion, setEmotion] = useState<EmotionTag>(UNRATED);
  const [mistake, setMistake] = useState<MistakeTag>(UNRATED);
  const [notes, setNotes] = useState("");
  const [screenshot, setScreenshot] = useState<string | null>(null);
  const [screenshotRemoved, setScreenshotRemoved] = useState(false);
  // Existing stored image (edit mode): storage path only. `screenshot` holds only new data: images.
  const [existingScreenshotPath, setExistingScreenshotPath] = useState<string | null>(null);
  const tShot = useTranslations("Screenshots");
  const signedShot = useSignedUrl(screenshotRemoved || screenshot ? null : existingScreenshotPath);
  const previewSrc = screenshot || signedShot.url;
  const hasImage = Boolean(screenshot || existingScreenshotPath) && !screenshotRemoved;
  const [compressionRatio, setCompressionRatio] = useState<number | null>(null);
  const [isProcessingImage, setIsProcessingImage] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [hasRestoredDraft, setHasRestoredDraft] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const draftKey = activeAccount ? `tradenote_drawer_draft_${activeAccount.id}` : null;
  const draftAccountId = activeAccount?.id ?? null;
  // X10: the draft screenshot is restored only once per closed->open transition,
  // so effect re-runs (riskSuggestion/initialData) never resurrect a removed image.
  const screenshotRestoredRef = useRef(false);
  // Fields are reset once per switch into "new trade", so nothing leaks from an earlier open or edit.
  const newFormSeededRef = useRef(false);
  // The draft keeps date/session only when picked by hand; otherwise a new trade means "now".
  const dateTouchedRef = useRef(false);
  const quotaNoticeShownRef = useRef(false);

  // Register as an open form so the global N hotkey stays a no-op while open.
  useFormOverlayRegistration("trade-drawer", isOpen);

  const handleClose = useCallback(() => {
    setHasRestoredDraft(false);
    onClose();
  }, [onClose]);

  const resetForm = useCallback(() => {
    const now = new Date();
    dateTouchedRef.current = false;
    setAsset(defaultAsset);
    setSide(null);
    setLotSize("1");
    setPnl("0");
    setPnlSign("+");
    setGrossPnl("");
    setFee("");
    setFunding("");
    setShowCostBreakdown(false);
    setRiskAmount(riskSuggestion);
    setRiskBadInput(false);
    setTradeDate(toDateTimeInput(now));
    setSession(detectSession(now));
    setSetup(UNRATED);
    setConfluences([]);
    setEmotion(UNRATED);
    setMistake(UNRATED);
    setNotes("");
    setScreenshot(null);
    setCompressionRatio(null);
  }, [riskSuggestion, defaultAsset]);

  // Reset or Populate form when drawer opens or tradeToEdit changes
  useEffect(() => {
    if (!isOpen) {
      screenshotRestoredRef.current = false;
      quotaNoticeShownRef.current = false;
      newFormSeededRef.current = false;
      return;
    }

    const timer = setTimeout(() => {
      if (tradeToEdit) {
        // Edit Mode
        newFormSeededRef.current = false;
        setCompressionRatio(null);
        setAsset(tradeToEdit.asset);
        setSide(tradeToEdit.side ?? null);
        setLotSize(tradeToEdit.lotSize.toString());
        setPnl(Math.abs(tradeToEdit.pnl).toString());
        setPnlSign(tradeToEdit.pnl < 0 ? "-" : "+");
        const hasCosts =
          tradeToEdit.grossPnl != null ||
          (tradeToEdit.fee ?? 0) !== 0 ||
          (tradeToEdit.funding ?? 0) !== 0;
        setGrossPnl(tradeToEdit.grossPnl != null ? String(tradeToEdit.grossPnl) : "");
        setFee(tradeToEdit.fee ? String(tradeToEdit.fee) : "");
        setFunding(tradeToEdit.funding ? String(tradeToEdit.funding) : "");
        setShowCostBreakdown(hasCosts);
        setRiskAmount(tradeToEdit.riskAmount != null ? tradeToEdit.riskAmount.toString() : "");
        setRiskBadInput(false);
        setTradeDate(toDateTimeInput(tradeToEdit.date));
        setSession(tradeToEdit.session || detectSession(new Date(tradeToEdit.date)));
        setSetup(tradeToEdit.setup);
        setConfluences(tradeToEdit.confluences || []);
        setEmotion(tradeToEdit.emotion || UNRATED);
        setMistake(tradeToEdit.mistake || UNRATED);
        setNotes(tradeToEdit.notes || "");
        setScreenshot(null);
        setExistingScreenshotPath(tradeToEdit.screenshotPath ?? null);
        setScreenshotRemoved(false);
        setActiveTab("execution");
      } else {
        // Create Mode: Check if draft exists
        let draftShot: string | null = null;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let draft: any = null;
        if (draftKey && typeof window !== "undefined") {
          try {
            const rawDraft = localStorage.getItem(draftKey);
            if (rawDraft) draft = JSON.parse(rawDraft);
          } catch (e) {
            console.error("Failed to parse drawer draft:", e);
          }
        }
        // The draft carries no date/session and not every field: start from fresh values first.
        if (!newFormSeededRef.current || (!draft && !initialData && !getHeldScreenshot(draftAccountId ?? ""))) {
          newFormSeededRef.current = true;
          resetForm();
        }
        if (draft) {
          if (draft.asset) setAsset(draft.asset);
          if (draft.side === "Long" || draft.side === "Short") setSide(draft.side);
          if (draft.lotSize) setLotSize(draft.lotSize);
          if (draft.pnl) setPnl(draft.pnl);
          if (draft.pnlSign) setPnlSign(draft.pnlSign);
          if (typeof draft.grossPnl === "string" && draft.grossPnl !== "") {
            setGrossPnl(draft.grossPnl);
            setShowCostBreakdown(true);
          }
          if (typeof draft.fee === "string" && draft.fee !== "") {
            setFee(draft.fee);
            setShowCostBreakdown(true);
          }
          if (typeof draft.funding === "string" && draft.funding !== "") {
            setFunding(draft.funding);
            setShowCostBreakdown(true);
          }
          if (typeof draft.riskAmount === "string") { setRiskAmount(draft.riskAmount); setRiskBadInput(false); }
          if (draft.date && draft.session) {
            dateTouchedRef.current = true;
            setTradeDate(draft.date);
            setSession(draft.session);
          }
          if (draft.setup) setSetup(draft.setup);
          if (draft.emotion) setEmotion(draft.emotion);
          if (draft.mistake) setMistake(draft.mistake);
          if (draft.notes) setNotes(draft.notes);
          if (draft.confluences) setConfluences(draft.confluences);
          // Only inline data: images are accepted (signed/http/blob URLs rejected).
          draftShot = sanitizeDraftScreenshot(draft.screenshot);
          }
        setHasRestoredDraft(!!draft);

        // Quota fallback: image kept in the session holder when the draft could not carry it.
        if (!screenshotRestoredRef.current) {
          screenshotRestoredRef.current = true;
          const shot = draftShot ?? (draftAccountId ? getHeldScreenshot(draftAccountId) : null);
          if (shot) setScreenshot(shot);
        }

        // If initialData provided from Quick Log, override
        if (initialData) {
          if (initialData.asset) setAsset(initialData.asset);
          if (initialData.side === "Long" || initialData.side === "Short") setSide(initialData.side);
          if (initialData.lotSize) setLotSize(initialData.lotSize.toString());
          if (initialData.pnl !== undefined) {
            setPnl(Math.abs(initialData.pnl).toString());
            setPnlSign(initialData.pnl < 0 ? "-" : "+");
          }
          if (initialData.riskAmount) { setRiskAmount(initialData.riskAmount.toString()); setRiskBadInput(false); }
          if (initialData.setup) setSetup(initialData.setup);
          if (initialData.notes) setNotes(initialData.notes);
        }
        setExistingScreenshotPath(null);
        setScreenshotRemoved(false);
        setActiveTab("execution");
      }
    }, 0);

    return () => clearTimeout(timer);
  }, [isOpen, tradeToEdit, initialData, riskSuggestion, draftKey, draftAccountId, resetForm]);

  // Draft Autosave (debounced 400ms, only in Create Mode)
  useEffect(() => {
    if (!isOpen || tradeToEdit || !draftKey || typeof window === "undefined") return;

    const timer = setTimeout(() => {
      if (!draftAccountId) return;
      const draftData = {
        asset,
        side,
        lotSize,
        pnl,
        pnlSign,
        grossPnl,
        fee,
        funding,
        riskAmount,
        setup,
        emotion,
        mistake,
        notes,
        confluences,
        ...(dateTouchedRef.current ? { date: tradeDate, session } : {}),
        // Only data: images are persisted; never signed/http/blob URLs (P1).
        screenshot: sanitizeDraftScreenshot(screenshot),
      };
      const status = writeDrawerDraft(draftAccountId, draftData);
      if ((status === "quota-image-kept" || status === "quota-image-kept-text-failed") && !quotaNoticeShownRef.current) {
        quotaNoticeShownRef.current = true;
        if (status === "quota-image-kept") toast.info(tDraft("quotaImageKept"));
        else toast.error(tDraft("quotaImageKeptTextFailed"));
      }
    }, 400);

    return () => clearTimeout(timer);
  }, [isOpen, tradeToEdit, draftKey, draftAccountId, asset, side, lotSize, pnl, pnlSign, grossPnl, fee, funding, riskAmount, setup, emotion, mistake, notes, confluences, tradeDate, session, screenshot, tDraft]);

  const handleDiscardDraft = useCallback(() => {
    if (draftAccountId && typeof window !== "undefined") {
      clearDrawerDraft(draftAccountId);
    }
    setHasRestoredDraft(false);
    resetForm();
    toast.info(t("toast_draft_cleared"));
  }, [draftAccountId, resetForm, t]);

  // Date Change with auto-session detection
  const handleDateChange = (val: string) => {
    dateTouchedRef.current = true;
    setTradeDate(val);
    if (val) {
      const d = new Date(val);
      if (!isNaN(d.getTime())) {
        setSession(detectSession(d));
      }
    }
  };

  // Live cost-breakdown computation: active whenever grossPnl has a value
  const hasCostBreakdown = grossPnl.trim() !== "";
  const costBreakdownNet = useMemo(() => {
    if (!hasCostBreakdown) return null;
    const g = Number(grossPnl.trim().replace(",", "."));
    const f = fee.trim() === "" ? 0 : Number(fee.trim().replace(",", "."));
    const fn = funding.trim() === "" ? 0 : Number(funding.trim().replace(",", "."));
    if (!Number.isFinite(g) || !Number.isFinite(f) || f < 0 || !Number.isFinite(fn)) return null;
    return computeNetPnlFromCosts(g, f, fn);
  }, [hasCostBreakdown, grossPnl, fee, funding]);

  // Live PnL & R calculation: shows exactly what will be saved
  const numericPnl = useMemo(
    () => (costBreakdownNet !== null ? costBreakdownNet : signedPnl(pnl, pnlSign) ?? 0),
    [costBreakdownNet, pnl, pnlSign],
  );

  // null = no risk set (blank input); the suggestion is never saved implicitly
  const liveRMultiple = useMemo(() => formRMultiple(numericPnl, riskAmount), [numericPnl, riskAmount]);

  const result = resultOfPnl(numericPnl);

  // Core image processor (Ultra-fast WebP compression)
  const processImageFile = useCallback(async (file: File | Blob) => {
    if (!file.type.startsWith("image/")) {
      toast.error(t("err_invalid_image"));
      return;
    }
    setIsProcessingImage(true);
    try {
      const res = await processClipboardImage(file);
      setScreenshot(res.dataUrl);
      setScreenshotRemoved(false);
      setCompressionRatio(res.ratioPercent);
      if (res.ratioPercent > 0) {
        toast.success(t("clipboard_pasted", { ratio: res.ratioPercent }));
      } else {
        toast.success(t("toast_screenshot_attached"));
      }
    } catch {
      const reader = new FileReader();
      reader.onload = () => {
        setScreenshot(reader.result as string);
        setScreenshotRemoved(false);
        toast.success(t("toast_screenshot_attached"));
      };
      reader.readAsDataURL(file);
    } finally {
      setIsProcessingImage(false);
    }
  }, [t]);

  // Global paste image support across all tabs
  useEffect(() => {
    if (!isOpen) return;
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.includes("image")) {
          const file = items[i].getAsFile();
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

  // Close on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      processImageFile(file);
    }
  };

  const handleToggleConfluence = (item: string) => {
    setConfluences((prev) => 
      prev.includes(item) ? prev.filter((c) => c !== item) : [...prev, item]
    );
  };

  const showFormError = (error: TradeFormError) => {
    if (error === "INVALID_RISK") {
      toast.warning(tRisk("invalidInput"));
      return;
    }
    const keys = {
      NO_ACCOUNT: "err_no_account",
      INVALID_ASSET: "err_invalid_asset",
      INVALID_LOT: "err_lot_size_positive",
      INVALID_PNL: "err_invalid_pnl",
      INVALID_DATE: "err_invalid_date",
      INVALID_COSTS: "err_invalid_costs",
    } as const;
    toast.error(t(keys[error]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const values = {
      asset, side, lotSize, pnl, pnlSign, grossPnl, fee, funding, riskAmount, riskBadInput, date: tradeDate, session,
      setup, confluences, emotion, mistake, notes, screenshot, screenshotRemoved,
    };
    // Locked trading day: the update carries only the allow-listed fields (notes/tags/screenshot).
    const built = tradeToEdit
      ? { edit: buildTradeUpdate(values, tradeToEdit, editRestricted) }
      : { add: buildNewTrade(values, activeAccount?.id) };
    const checked = built.edit ?? built.add!;
    if (!checked.ok) {
      showFormError(checked.error);
      return;
    }
    setIsSubmitting(true);

    try {
      if (built.edit?.ok) {
        await updateTrade(tradeToEdit!.id, built.edit.value);
      } else if (built.add?.ok) {
        await addTrade(built.add.value);
        // Clear local draft + held image ONLY upon successful save
        if (draftAccountId && typeof window !== "undefined") {
          clearDrawerDraft(draftAccountId);
        }
      }
      toast.success(t("toast_saved_success"));
      onSaved();
      onClose();
    } catch (err: unknown) {
      // Save failed: keep the drawer open with every entered value (and the draft).
      if (err instanceof HardStopError) {
        toast.error(tHardStop("lockedSubmit"));
      } else if (err instanceof SaveTradeError) {
        toast.error(tTrade("saveError.failed", { detail: err.detail }));
      } else {
        const msg = err instanceof Error ? err.message : "Error saving trade.";
        toast.error(msg);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 overflow-hidden flex justify-end">
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={handleClose}
            className="fixed inset-0 bg-black/60 backdrop-blur-sm transition-opacity"
          />

          {/* Drawer Container */}
          <motion.div
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", damping: 28, stiffness: 300 }}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={clsx(
              "relative w-full max-w-xl h-full bg-gray-950/95 border-l border-white/10 shadow-2xl flex flex-col z-50 text-white overflow-hidden transition-all duration-500",
              isDragging && "ring-2 ring-emerald-500/50"
            )}
          >
            {/* Drag & Drop Visual Overlay */}
            <AnimatePresence>
              {isDragging && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  className="absolute inset-0 z-50 bg-gray-950/90 backdrop-blur-sm border-2 border-dashed border-emerald-400 flex flex-col items-center justify-center gap-3 p-6 text-center pointer-events-none"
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

            {/* Drawer Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-white/10 bg-gray-900/50 backdrop-blur-md shrink-0">
              <div>
                <h3 className="text-lg font-bold tracking-tight text-white flex items-center gap-2">
                  <div className="p-1.5 rounded-lg transition-colors bg-emerald-500/20 text-emerald-400">
                    <Zap className="w-4 h-4" />
                  </div>
                  {tradeToEdit ? t("title_edit") : t("title_new")}
                </h3>
                <p className="text-xs text-gray-400 mt-0.5">
                  {tradeToEdit ? t("subtitle_edit") : t("subtitle_new")}
                </p>
              </div>
              <button
                type="button"
                onClick={handleClose}
                className="p-2 text-gray-400 hover:text-white rounded-xl hover:bg-white/10 transition-colors"
                aria-label={t("closeDrawer")}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Restored Draft Notice Banner */}
            {hasRestoredDraft && !tradeToEdit && (
              <div className="px-6 py-2.5 bg-emerald-500/10 border-b border-emerald-500/20 flex items-center justify-between gap-3 text-xs text-emerald-300">
                <span className="flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  {t("draft_found_banner")}
                </span>
                <button
                  type="button"
                  onClick={handleDiscardDraft}
                  className="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 font-medium transition-colors"
                >
                  {t("draft_discard")}
                </button>
              </div>
            )}

            {/* Hard Stop: non-dismissable */}
            <HardStopBanner state={hardStop} className="mx-6 mt-3" />
            {!tradeToEdit && !hardStop.locked && hardStop.tradeCountExceeded && hardStop.maxTradesPerDay !== null && (
              <div
                role="alert"
                data-testid="max-trades-warning-banner"
                className="mx-6 mt-3 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3.5 py-2.5 flex items-start gap-2.5 text-amber-200"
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
            {editRestricted && (
              <p className="mx-6 mt-2 text-[11px] text-rose-300" data-testid="hard-stop-edit-restricted">
                {tHardStop("editRestricted")}
              </p>
            )}

            {/* Tabs Header */}
            <div className="flex border-b border-white/10 bg-gray-900/30 shrink-0">
              <button
                type="button"
                onClick={() => setActiveTab("execution")}
                className={clsx(
                  "flex-1 py-3 text-xs font-semibold uppercase tracking-wider border-b-2 transition-all flex items-center justify-center gap-2",
                  activeTab === "execution"
                    ? "border-emerald-500 text-emerald-400 bg-white/[0.02]"
                    : "border-transparent text-gray-400 hover:text-gray-200"
                )}
              >
                <TrendingUp className="w-3.5 h-3.5" />
                {t("tab_execution")}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("psychology")}
                className={clsx(
                  "flex-1 py-3 text-xs font-semibold uppercase tracking-wider border-b-2 transition-all flex items-center justify-center gap-2",
                  activeTab === "psychology"
                    ? "border-emerald-500 text-emerald-400 bg-white/[0.02]"
                    : "border-transparent text-gray-400 hover:text-gray-200"
                )}
              >
                <Star className="w-3.5 h-3.5" />
                <span>{t("tab_psychology")}</span>
                {hasImage && (
                  <span className="px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-mono border border-emerald-500/40 flex items-center gap-1">
                    📷 {t("has_image_badge")}
                  </span>
                )}
              </button>
            </div>

            {/* Drawer Body (Scrollable) */}
            <form id="drawer-trade-form" onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-6 [&_:disabled]:opacity-50 [&_:disabled]:cursor-not-allowed">
              {activeTab === "execution" ? (
                /* TAB 1: EXECUTION DATA */
                <div className="space-y-5">
                  {/* Asset Selection */}
                  <div>
                    <div className="flex justify-between items-center mb-2">
                      <label className="text-xs font-semibold uppercase tracking-wider text-gray-300">
                        {t("asset_label")}
                      </label>
                      <span className="text-[11px] text-gray-400">{activeAccount?.name}</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5 mb-2.5">
                      {quickAssets.map((sym) => (
                        <button
                          key={sym}
                          type="button"
                          disabled={editRestricted}
                          onClick={() => setAsset(sym)}
                          className={clsx(
                            "px-2.5 py-1 rounded-lg text-xs font-mono font-bold transition-all border",
                            asset === sym
                              ? "bg-emerald-500/20 border-emerald-500/50 text-emerald-300 shadow-sm"
                              : "bg-white/5 border-white/5 text-gray-400 hover:text-white hover:bg-white/10"
                          )}
                        >
                          {sym}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        required
                        value={asset}
                        disabled={editRestricted}
                        onChange={(e) => setAsset(e.target.value.toUpperCase())}
                        placeholder="e.g. BTCUSDT, EURUSD, MNQ..."
                        className="flex-1 rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-sm text-white font-mono uppercase focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all"
                      />
                      <div className="flex items-center gap-1 shrink-0" role="group" aria-label={t("side_label")}>
                        {([null, "Long", "Short"] as const).map((opt) => {
                          const active = side === opt;
                          return (
                            <button
                              key={opt ?? "none"}
                              type="button"
                              disabled={editRestricted}
                              onClick={() => setSide(opt)}
                              className={clsx(
                                "px-2.5 py-2 rounded-lg text-xs font-bold transition-colors border",
                                active
                                  ? opt === "Long"
                                    ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                                    : opt === "Short"
                                      ? "bg-rose-500/20 text-rose-300 border-rose-500/40"
                                      : "bg-white/15 text-white border-white/25"
                                  : "bg-white/5 text-gray-400 border-white/10 hover:text-white hover:bg-white/10"
                              )}
                            >
                              {opt === "Long" ? t("side_long") : opt === "Short" ? t("side_short") : t("side_none")}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* Lot Size & Net PnL */}
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold uppercase tracking-wider text-gray-300 mb-1.5">
                        {t("lot_size_label")}
                      </label>
                      <input
                        type="number"
                        step="any"
                        required
                        value={lotSize}
                        disabled={editRestricted}
                        onChange={(e) => setLotSize(e.target.value)}
                        className="w-full rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-sm text-white font-mono font-bold focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold uppercase tracking-wider text-gray-300 mb-1.5">
                        {t("pnl_label")}
                      </label>
                      <div className="flex rounded-xl border border-white/10 bg-white/5 overflow-hidden focus-within:border-emerald-500 focus-within:ring-1 focus-within:ring-emerald-500 transition-all">
                        <button
                          type="button"
                          disabled={editRestricted || hasCostBreakdown}
                          onClick={() => setPnlSign((prev) => (prev === "+" ? "-" : "+"))}
                          className={clsx(
                            "px-3 font-mono font-bold text-sm transition-colors border-r border-white/10 flex items-center justify-center",
                            (hasCostBreakdown ? numericPnl >= 0 : pnlSign === "+")
                              ? "bg-emerald-500/20 text-emerald-400"
                              : "bg-rose-500/20 text-rose-400"
                          )}
                        >
                          {hasCostBreakdown ? (numericPnl < 0 ? "-" : "+") : pnlSign}
                        </button>
                        <input
                          type="number"
                          step="any"
                          required={!hasCostBreakdown}
                          value={hasCostBreakdown ? (costBreakdownNet !== null ? String(Math.abs(costBreakdownNet)) : "") : pnl}
                          disabled={editRestricted || hasCostBreakdown}
                          onChange={(e) => setPnl(e.target.value)}
                          className={clsx(
                            "w-full bg-transparent px-3 py-2 text-sm font-mono font-bold outline-none tabular-nums",
                            numericPnl > 0 ? "text-emerald-400" : numericPnl < 0 ? "text-rose-400" : "text-gray-300"
                          )}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Collapsible Fee & Funding Breakdown */}
                  <div className="rounded-lg border border-white/10 bg-white/[0.02]">
                    <button
                      type="button"
                      onClick={() => setShowCostBreakdown((v) => !v)}
                      className="w-full flex items-center justify-between px-3.5 py-2 text-xs font-semibold text-gray-300 hover:text-white transition-colors"
                    >
                      <span>{t("costs_toggle")}</span>
                      <ChevronDown className={clsx("w-4 h-4 transition-transform", showCostBreakdown && "rotate-180")} />
                    </button>
                    {showCostBreakdown && (
                      <div className="px-3.5 pb-3.5 pt-1 border-t border-white/10 space-y-2.5">
                        <div className="grid grid-cols-3 gap-2.5">
                          <div>
                            <label className="block text-xs text-gray-400 mb-1">{t("costs_gross_label")}</label>
                            <input
                              type="number"
                              step="any"
                              value={grossPnl}
                              disabled={editRestricted}
                              onChange={(e) => setGrossPnl(e.target.value)}
                              placeholder="0.00"
                              className="w-full rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs text-white font-mono outline-none focus:border-emerald-500"
                            />
                          </div>
                          <div>
                            <label className="block text-xs text-gray-400 mb-1">{t("costs_fee_label")}</label>
                            <input
                              type="number"
                              step="any"
                              min="0"
                              value={fee}
                              disabled={editRestricted}
                              onChange={(e) => setFee(e.target.value)}
                              placeholder="0.00"
                              className="w-full rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs text-white font-mono outline-none focus:border-emerald-500"
                            />
                          </div>
                          <div>
                            <label className="block text-xs text-gray-400 mb-1">{t("costs_funding_label")}</label>
                            <input
                              type="number"
                              step="any"
                              value={funding}
                              disabled={editRestricted}
                              onChange={(e) => setFunding(e.target.value)}
                              placeholder="0.00"
                              className="w-full rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs text-white font-mono outline-none focus:border-emerald-500"
                            />
                          </div>
                        </div>
                        <p className="text-xs text-gray-400">
                          {costBreakdownNet !== null
                            ? t("costs_auto_net_hint", { net: fmt.money(costBreakdownNet, { sign: "always", respectPrivacy: false }) })
                            : t("costs_manual_hint")}
                        </p>
                      </div>
                    )}
                  </div>

                  {/* Risk 1R & Live R-Multiple Preview */}
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <div className="flex justify-between items-center mb-1.5">
                        <label className="text-xs font-semibold uppercase tracking-wider text-gray-300">
                          {t("risk_amount_label")}
                        </label>
                        <span className="text-[10px] text-emerald-400 font-mono">1R Standard</span>
                      </div>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={riskAmount}
                        disabled={editRestricted}
                        placeholder={tRisk("noRiskSet")}
                        onChange={(e) => { setRiskAmount(e.target.value); setRiskBadInput(e.target.validity.badInput); }}
                        className="w-full rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-sm text-white font-mono font-bold focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all tabular-nums"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold uppercase tracking-wider text-gray-300 mb-1.5">
                        R-Multiple (Live)
                      </label>
                      <div className={clsx(
                        "h-[38px] rounded-xl border px-3.5 flex items-center justify-between font-mono font-bold text-sm tabular-nums transition-all",
                        liveRMultiple != null && liveRMultiple > 0 ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400" :
                        liveRMultiple != null && liveRMultiple < 0 ? "bg-rose-500/10 border-rose-500/30 text-rose-400" :
                        "bg-white/5 border-white/10 text-gray-400"
                      )}>
                        <span>{liveRMultiple == null ? tRisk("noRiskSet") : liveRMultiple > 0 ? `+${liveRMultiple}R` : `${liveRMultiple}R`}</span>
                        <span className="text-[10px] uppercase font-semibold text-gray-400">{result}</span>
                      </div>
                    </div>
                  </div>

                  {/* Date & Time with Session */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold uppercase tracking-wider text-gray-300 mb-1.5 flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5 text-blue-400" />
                        {t("datetime_label")}
                      </label>
                      <input
                        type="datetime-local"
                        required
                        value={tradeDate}
                        disabled={editRestricted}
                        onChange={(e) => handleDateChange(e.target.value)}
                        className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-white font-mono focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all [color-scheme:dark]"
                      />
                    </div>

                    <div>
                      <div className="flex justify-between items-center mb-1.5">
                        <label className="text-xs font-semibold uppercase tracking-wider text-gray-300 flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 text-purple-400" />
                          {t("session_label")}
                        </label>
                        <span className="text-[10px] text-purple-400 font-mono">Auto</span>
                      </div>
                      <select
                        value={session}
                        disabled={editRestricted}
                        onChange={(e) => { dateTouchedRef.current = true; setSession(e.target.value); }}
                        className="w-full rounded-xl border border-white/10 bg-gray-900 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all cursor-pointer"
                      >
                        {merged([...SESSIONS], [session]).map((s) => (
                          <option key={s} value={s}>{s}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              ) : (
                /* TAB 2: PSYCHOLOGY */
                <div className="space-y-5">
                  {/* Confluences Chips */}
                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-gray-300 mb-2">
                      {t("confluences_label")}
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {merged(COMMON_CONFLUENCES, preferences?.confluenceTags ?? [], tradeToEdit?.confluences ?? [], confluences).map((conf) => {
                        const active = confluences.includes(conf);
                        return (
                          <button
                            key={conf}
                            type="button"
                            onClick={() => handleToggleConfluence(conf)}
                            className={clsx(
                              "px-2.5 py-1 rounded-lg text-xs font-medium border transition-all",
                              active
                                ? "bg-indigo-500/20 border-indigo-500/40 text-indigo-300 shadow-sm"
                                : "bg-white/5 border-white/5 text-gray-400 hover:bg-white/10 hover:text-gray-300"
                            )}
                          >
                            {tTag(conf)}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Emotion & Mistake */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold uppercase tracking-wider text-gray-300 mb-1.5">
                        {t("emotion_label")}
                      </label>
                      <select
                        value={emotion}
                        onChange={(e) => setEmotion(e.target.value)}
                        className="w-full rounded-xl border border-white/10 bg-gray-900 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all cursor-pointer"
                      >
                        <option value={UNRATED}>{tPsych("chooseEmotion")}</option>
                        {merged(DEFAULT_EMOTIONS, preferences?.psychologyTags ?? [], [tradeToEdit?.emotion, emotion]).map((em) => (
                          <option key={em} value={em}>{tTag(em)}</option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold uppercase tracking-wider text-gray-300 mb-1.5">
                        {t("mistake_label")}
                      </label>
                      <select
                        value={mistake}
                        onChange={(e) => setMistake(e.target.value)}
                        className="w-full rounded-xl border border-white/10 bg-gray-900 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all cursor-pointer"
                      >
                        <option value={UNRATED}>{tPsych("chooseMistake")}</option>
                        {merged(DEFAULT_MISTAKES, preferences?.mistakeTags ?? [], [tradeToEdit?.mistake, mistake]).map((m) => (
                          <option key={m} value={m}>{tTag(m)}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Notes */}
                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-gray-300 mb-1.5">
                      {t("notes_label")}
                    </label>
                    <textarea
                      rows={3}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder={t("notes_placeholder")}
                      className="w-full rounded-xl border border-white/10 bg-white/5 p-3 text-xs text-white placeholder-gray-500 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none transition-all resize-none"
                    />
                  </div>

                  {/* Screenshot Upload / Paste */}
                  <div>
                    <div className="flex justify-between items-center mb-1.5">
                      <label className="text-xs font-semibold uppercase tracking-wider text-gray-300">
                        {t("screenshot_label")}
                      </label>
                      <span className="text-[10px] text-emerald-400/80 font-mono">
                        {t("paste_hint")}
                      </span>
                    </div>

                    {isProcessingImage ? (
                      <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center gap-3 text-emerald-300 text-xs font-semibold animate-pulse">
                        <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
                        <span>{t("processing_image")}</span>
                      </div>
                    ) : hasImage ? (
                      <div className="relative rounded-xl border border-white/10 overflow-hidden bg-black/40 group max-h-52">
                        {previewSrc ? (
                          <img
                            src={previewSrc}
                            alt={tShot("chartAlt")}
                            className="w-full h-auto object-cover max-h-52"
                          />
                        ) : signedShot.error ? (
                          <div className="flex h-32 flex-col items-center justify-center gap-1 text-xs text-rose-300">
                            <span>{tShot("loadError")}</span>
                            <button type="button" onClick={signedShot.retry} className="underline text-emerald-300">
                              {tShot("retry")}
                            </button>
                          </div>
                        ) : (
                          <div className="flex h-32 items-center justify-center text-xs text-gray-400 animate-pulse">
                            {tShot("signing")}
                          </div>
                        )}

                        {/* Floating Optimization Badge */}
                        <div className="absolute top-3 left-3 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/80 backdrop-blur-md border border-emerald-500/40 text-[11px] font-mono font-bold text-emerald-300 shadow-lg">
                          <Sparkles className="w-3 h-3 text-emerald-400" />
                          <span>
                            {compressionRatio && compressionRatio > 0
                              ? `WebP -${compressionRatio}%`
                              : t("paste_badge")}
                          </span>
                        </div>

                        <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                          <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            className="px-3 py-1.5 rounded-lg bg-white/20 hover:bg-white/30 text-white text-xs font-medium transition-all"
                          >
                            <Upload className="w-3.5 h-3.5 inline mr-1" />
                            {c("edit")}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setScreenshot(null);
                              // Explicit removal: drop the held copy AND the stored draft image now
                              // (closing within the 400ms autosave debounce must not resurrect it).
                              if (draftAccountId && !tradeToEdit) removeDraftScreenshot(draftAccountId);
                              setExistingScreenshotPath(null);
                              setScreenshotRemoved(true);
                              setCompressionRatio(null);
                            }}
                            className="px-3 py-1.5 rounded-lg bg-rose-500/30 hover:bg-rose-500/50 text-rose-200 text-xs font-medium transition-all"
                          >
                            <Trash2 className="w-3.5 h-3.5 inline mr-1" />
                            {t("remove_screenshot")}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div
                        onClick={() => fileInputRef.current?.click()}
                        className="border border-dashed border-white/20 rounded-xl p-5 text-center hover:border-emerald-500/50 hover:bg-white/[0.02] transition-all cursor-pointer flex flex-col items-center justify-center gap-2 group"
                      >
                        <div className="p-2.5 rounded-xl bg-white/5 group-hover:bg-emerald-500/10 text-gray-400 group-hover:text-emerald-400 transition-colors">
                          <ImageIcon className="w-5 h-5" />
                        </div>
                        <div>
                          <p className="text-xs text-gray-200 font-semibold">{t("drag_drop_hint")}</p>
                          <p className="text-[11px] text-gray-500 mt-0.5">Ultra-fast auto-compress WebP (&lt;250KB)</p>
                        </div>
                      </div>
                    )}
                    <input
                      type="file"
                      ref={fileInputRef}
                      onChange={handleFileChange}
                      accept="image/*"
                      className="hidden"
                    />
                  </div>
                </div>
              )}
            </form>

            {!tradeToEdit && hardStop.locked && (
              <p className="px-6 py-2 text-right text-[11px] text-rose-300 border-t border-white/10 shrink-0" data-testid="after-limit-note">
                {tHardStop("afterLimitNote")}
              </p>
            )}

            {/* Drawer Footer */}
            <div className="px-6 py-4 border-t border-white/10 bg-gray-900/60 backdrop-blur-md shrink-0 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={handleClose}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-gray-400 hover:text-white hover:bg-white/10 transition-colors"
              >
                {t("cancel_btn")}
              </button>

              <div className="flex items-center gap-2">
                {activeTab === "execution" ? (
                  <button
                    type="button"
                    onClick={() => setActiveTab("psychology")}
                    className="px-4 py-2 rounded-xl text-xs font-semibold bg-white/10 hover:bg-white/15 text-white transition-all flex items-center gap-1.5"
                  >
                    <span>{t("tab_psychology")}</span>
                    <span>→</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveTab("execution")}
                    className="px-4 py-2 rounded-xl text-xs font-semibold bg-white/10 hover:bg-white/15 text-white transition-all flex items-center gap-1.5"
                  >
                    <span>←</span>
                    <span>{t("tab_execution")}</span>
                  </button>
                )}

                <button
                  type="submit"
                  form="drawer-trade-form"
                  disabled={isSubmitting}
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-emerald-500 hover:bg-emerald-400 text-gray-950 transition-all shadow-lg shadow-emerald-500/20 disabled:opacity-50 flex items-center gap-1.5"
                >
                  {isSubmitting ? (
                    <span>{t("saving_btn")}</span>
                  ) : (
                    <span>{tradeToEdit ? t("save_btn_edit") : t("save_btn_new")}</span>
                  )}
                </button>
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
