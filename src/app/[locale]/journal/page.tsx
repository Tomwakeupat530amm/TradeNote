"use client";

import { useState, useEffect, useMemo, useCallback, useRef, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { Link } from "@/i18n/routing";
import { useTradeStore, Trade, HardStopError, type BulkUpdateTradesPatch } from "@/store/useTradeStore";
import { useHardStop } from "@/hooks/useHardStop";
import { useTradingDay } from "@/hooks/useTradingDay";
import { accountResetOverride } from "@/lib/propRisk";
import { isTradingDayInTimeframe, type TimeframeFilter } from "@/lib/analyticsMath";
import { UNRATED } from "@/lib/psychology";
import { hasConfiguredAccountRisk, suggestedRiskInput, toPositiveNumber } from "@/lib/risk";
import { useAccountStore } from "@/store/useAccountStore";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { detectSession, getSessionBadgeColor, TradingSession } from "@/lib/sessionUtils";
import { getAssetBadgeStyle } from "@/lib/assetColors";
import TradeDetailsModal from "@/components/TradeDetailsModal";
import { UnratedMistakeTag } from "@/components/UnratedMistakeTag";
import { AutoMistakeBadges } from "@/components/AutoMistakeBadges";
import { useAutoMistakes } from "@/hooks/useAutoMistakes";
import { EmptyState } from "@/components/EmptyState";
import { JournalCalendarView } from "@/components/JournalCalendarView";
import { TradeSlideOverDrawer } from "@/components/TradeSlideOverDrawer";
import { ImportTradesModal } from "@/components/ImportTradesModal";
import { exportTradesToCsv } from "@/lib/csvImport";
import { Button, Modal } from "@/components/ui";
import { useFormOverlayRegistration } from "@/store/useFormOverlayStore";
import { PlusCircle, Trash2, AlignJustify, ChevronDown, ChevronLeft, ChevronRight, Calendar as CalendarIcon, RotateCcw, AlertTriangle, Lock, Edit3, Image as ImageIcon, FileText, Upload, Download, Loader2 } from "lucide-react";
import { format } from "date-fns";
import { motion, AnimatePresence } from "framer-motion";
import { toast } from "sonner";
import clsx from "clsx";
import { useTranslations } from "next-intl";
import { useTagTranslation } from "@/hooks/useTagTranslation";
import { winRate as statsWinRate } from "@/lib/stats";
import { ESTIMATED_RISK_PARAM, isEstimatedRiskFilterOn, isEstimatedTrade } from "@/lib/estimatedRisk";
import { EstimatedRiskBadge } from "@/components/EstimatedRiskBadge";
import { TradesLoadBanner } from "@/components/TradesLoadBanner";
import { useFormat } from "@/lib/useFormat";

const SESSIONS: TradingSession[] = ["Asian", "London", "London-NY Overlap", "New York"];
const DEFAULT_MISTAKES = ["None", "Moved SL", "Early Entry", "Late Entry", "Overleveraged", "Forced Trade", "Chasing", "Early Exit"];
const DEFAULT_EMOTIONS = ["Calm", "FOMO", "Greedy", "Fearful", "Revenge", "Confident", "Hesitant"];

function JournalContent() {
  const { accounts, activeAccountId } = useAccountStore();
  const { trades, deleteTrade, bulkUpdateTrades, bulkDeleteTrades } = useTradeStore();
  const tradesLoading = useTradeStore(s => s.isLoading);
  const { preferences, fetchPreferences } = usePreferenceStore();
  const fmt = useFormat();
  const [isAdding, setIsAdding] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"table" | "calendar">("table");
  const [calendarDate, setCalendarDate] = useState(new Date());
  const [selectedCalendarDate, setSelectedCalendarDate] = useState<Date | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  // Giữ id (không giữ snapshot) để modal luôn đọc bản mới nhất từ store: sau khi sửa ảnh,
  // snapshot cũ trỏ tới file đã bị GC xóa (P1 EVL F1).
  const [selectedTradeId, setSelectedTradeId] = useState<string | null>(null);
  const [tradeToEdit, setTradeToEdit] = useState<Trade | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Trade | null>(null);
  const [deletingIds, setDeletingIds] = useState<ReadonlySet<string>>(new Set());
  const cancelDeleteRef = useRef<HTMLButtonElement>(null);
  useFormOverlayRegistration("journal-delete", pendingDelete !== null);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [bulkRiskInput, setBulkRiskInput] = useState("");
  const [isBulkWorking, setIsBulkWorking] = useState(false);
  const [pendingBulkDelete, setPendingBulkDelete] = useState(false);
  const cancelBulkDeleteRef = useRef<HTMLButtonElement>(null);
  const headerCheckboxRef = useRef<HTMLInputElement>(null);
  useFormOverlayRegistration("journal-bulk-delete", pendingBulkDelete);
  const [initialTradeData, setInitialTradeData] = useState<Partial<Trade> | undefined>(undefined);

  const t = useTranslations("Journal");
  const tCommon = useTranslations("Common");
  const tTag = useTagTranslation();
  const tHardStop = useTranslations("HardStop");
  const hardStop = useHardStop();
  const tradingDay = useTradingDay();
  const autoMistakes = useAutoMistakes(activeAccountId);

  const searchParams = useSearchParams();
  const tRisk = useTranslations("Risk");
  // `?estimatedRisk=1` (from the Accounts banner) narrows the list to estimated-risk trades.
  const estimatedOnly = isEstimatedRiskFilterOn(searchParams?.get(ESTIMATED_RISK_PARAM));

  // Multi-dimensional filters
  const [filterResult, setFilterResult] = useState<string>("All");
  const [filterSession, setFilterSession] = useState<string>("All");
  const [filterTimeframe, setFilterTimeframe] = useState<string>("all");
  const [filterMistake, setFilterMistake] = useState<string>("All");

  const activeAccount = accounts.find(a => a.id === activeAccountId);
  const accountTrades = trades.filter(t => t.accountId === activeAccountId);
  const availableMistakes = useMemo(() => {
    const set = new Set<string>();
    for (const tr of trades) {
      if (tr.accountId !== activeAccountId) continue;
      if (tr.mistake && tr.mistake !== "None" && tr.mistake !== UNRATED) set.add(tr.mistake);
    }
    for (const m of preferences?.mistakeTags ?? []) {
      if (m && m !== "None" && m !== UNRATED) set.add(m);
    }
    return Array.from(set).sort();
  }, [trades, activeAccountId, preferences?.mistakeTags]);

  const bulkMistakeOptions = useMemo(() => {
    const seen = new Set<string>(["None", UNRATED]);
    const rest: string[] = [];
    for (const m of [...DEFAULT_MISTAKES, ...availableMistakes]) {
      if (!m || seen.has(m)) continue;
      seen.add(m);
      rest.push(m);
    }
    return ["None", UNRATED, ...rest];
  }, [availableMistakes]);

  const bulkEmotionOptions = useMemo(() => {
    const seen = new Set<string>([UNRATED]);
    const rest: string[] = [];
    for (const em of [
      ...DEFAULT_EMOTIONS,
      ...(preferences?.psychologyTags ?? []),
      ...trades.filter(tr => tr.accountId === activeAccountId).map(tr => tr.emotion),
    ]) {
      if (!em || seen.has(em)) continue;
      seen.add(em);
      rest.push(em);
    }
    return [UNRATED, ...rest];
  }, [trades, activeAccountId, preferences?.psychologyTags]);

  const hasAccount1R = hasConfiguredAccountRisk(activeAccount);
  const account1RInput = useMemo(() => (hasAccount1R ? suggestedRiskInput(activeAccount) : ""), [hasAccount1R, activeAccount]);
  const selectedTrade: Trade | null = selectedTradeId
    ? trades.find(t => t.id === selectedTradeId) ?? null
    : null;

  // Daily Loss Warning / Hard Stop: one decision (evaluateHardStop via useHardStop, trading-day net PnL).
  // The warning still shows when enforcement is off (D-9); only the lock needs `enforced`.
  const dailyLossRule = useMemo(() => {
    if (!hardStop.configured || hardStop.limit === null) return null;
    const isBreached = hardStop.state === "breach";
    return {
      maxLossLimit: hardStop.limit,
      currentLoss: hardStop.lossToday,
      lossPercent: Math.min(100, Math.round(hardStop.pct)),
      isWarning: hardStop.state === "warn",
      isBreached,
      enableHardStop: hardStop.enforced,
    };
  }, [hardStop]);
  const resetOverride = useMemo(() => accountResetOverride(activeAccount), [activeAccount]);

  const filteredTrades = useMemo(() => {
    return accountTrades.filter(t => {
      const matchesSearch = t.asset.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesResult = filterResult === "All" || t.result === filterResult;
      const matchesSession = filterSession === "All" || (t.session || detectSession(t.date)) === filterSession;
      const matchesMistake = filterMistake === "All" || t.mistake === filterMistake;

      let matchesTimeframe = true;
      if (filterTimeframe !== "all") {
        const now = new Date();
        const todayKey = tradingDay.key(now, resetOverride);
        const tradeKey = tradingDay.key(t.date, resetOverride);
        matchesTimeframe =
          todayKey !== null &&
          tradeKey !== null &&
          isTradingDayInTimeframe(tradeKey, todayKey, filterTimeframe as TimeframeFilter);
      }

      const matchesEstimated = !estimatedOnly || isEstimatedTrade(t);

      return matchesSearch && matchesResult && matchesSession && matchesMistake && matchesTimeframe && matchesEstimated;
    });
  }, [accountTrades, searchQuery, filterResult, filterSession, filterMistake, filterTimeframe, estimatedOnly, tradingDay, resetOverride]);

  const hasActiveFilters = searchQuery !== "" || filterResult !== "All" || filterSession !== "All" || filterMistake !== "All" || filterTimeframe !== "all";

  // --- Pagination Logic (30 trades per page) ---
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 30;

  // Auto reset to page 1 on filter change, account switch or a (re)load of the full history (P6 B5)
  const filterKey = `${searchQuery}_${filterResult}_${filterSession}_${filterMistake}_${filterTimeframe}_${estimatedOnly}_${activeAccountId}_${tradesLoading}`;
  const [prevFilterKey, setPrevFilterKey] = useState(filterKey);

  if (filterKey !== prevFilterKey) {
    setPrevFilterKey(filterKey);
    setCurrentPage(1);
  }

  // Clear selection on account switch; automatically prune against filteredTrades otherwise.
  const [prevSelectedAccountId, setPrevSelectedAccountId] = useState(activeAccountId);
  if (activeAccountId !== prevSelectedAccountId) {
    setPrevSelectedAccountId(activeAccountId);
    if (selectedIds.size > 0) setSelectedIds(new Set());
  }

  const filteredIdSet = useMemo(() => new Set(filteredTrades.map(tr => tr.id)), [filteredTrades]);
  const effectiveSelectedIds = useMemo(() => {
    if (selectedIds.size === 0) return selectedIds;
    let changed = false;
    for (const id of selectedIds) {
      if (!filteredIdSet.has(id)) {
        changed = true;
        break;
      }
    }
    if (!changed) return selectedIds;
    const pruned = new Set<string>();
    for (const id of selectedIds) {
      if (filteredIdSet.has(id)) pruned.add(id);
    }
    return pruned;
  }, [selectedIds, filteredIdSet]);

  const allFilteredSelected = filteredTrades.length > 0 && effectiveSelectedIds.size === filteredTrades.length;
  const someFilteredSelected = effectiveSelectedIds.size > 0 && effectiveSelectedIds.size < filteredTrades.length;
  const selectedLockedCount = useMemo(
    () => filteredTrades.filter(tr => effectiveSelectedIds.has(tr.id) && hardStop.isLockedDay(tr.date)).length,
    [filteredTrades, effectiveSelectedIds, hardStop],
  );

  useEffect(() => {
    if (headerCheckboxRef.current) {
      headerCheckboxRef.current.indeterminate = someFilteredSelected;
    }
  }, [someFilteredSelected]);

  const toggleSelectAllFiltered = useCallback(() => {
    if (allFilteredSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredTrades.map(tr => tr.id)));
    }
  }, [allFilteredSelected, filteredTrades]);

  const toggleSelectTrade = useCallback((id: string) => {
    setSelectedIds(prev => {
      const next = new Set<string>();
      for (const existing of prev) {
        if (filteredIdSet.has(existing)) next.add(existing);
      }
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, [filteredIdSet]);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setBulkRiskInput("");
  }, []);

  const handleBulkUpdate = useCallback(async (patch: BulkUpdateTradesPatch) => {
    const ids = Array.from(effectiveSelectedIds);
    if (ids.length === 0 || isBulkWorking) return;
    setIsBulkWorking(true);
    try {
      const res = await bulkUpdateTrades(ids, patch);
      if (res.updatedCount > 0 && res.skippedLockedCount > 0) {
        toast.warning(t('bulk_update_partial', { updated: res.updatedCount, skipped: res.skippedLockedCount }));
      } else if (res.updatedCount > 0 && res.errorCount > 0) {
        toast.warning(t('bulk_update_partial_error', { updated: res.updatedCount, errors: res.errorCount }));
      } else if (res.updatedCount > 0) {
        toast.success(t('bulk_update_success', { count: res.updatedCount }));
      } else if (res.skippedLockedCount > 0) {
        toast.error(t('bulk_update_all_locked', { skipped: res.skippedLockedCount }));
      } else if (res.errorCount > 0) {
        toast.error(t('bulk_update_failed'));
      }
      if ('riskAmount' in patch && res.updatedCount > 0) {
        setBulkRiskInput("");
      }
    } catch {
      toast.error(t('bulk_update_failed'));
    } finally {
      setIsBulkWorking(false);
    }
  }, [effectiveSelectedIds, isBulkWorking, bulkUpdateTrades, t]);

  const handleBulkRiskApply = useCallback(async () => {
    const parsed = toPositiveNumber(bulkRiskInput);
    if (parsed === null) {
      toast.warning(tRisk("invalidInput"));
      return;
    }
    await handleBulkUpdate({ riskAmount: parsed });
  }, [bulkRiskInput, handleBulkUpdate, tRisk]);

  const handleBulkDeleteConfirm = useCallback(async () => {
    const ids = Array.from(effectiveSelectedIds);
    setPendingBulkDelete(false);
    if (ids.length === 0 || isBulkWorking) return;
    setIsBulkWorking(true);
    try {
      const res = await bulkDeleteTrades(ids);
      if (res.deletedCount > 0 && res.skippedLockedCount > 0) {
        toast.warning(t('bulk_delete_partial', { deleted: res.deletedCount, skipped: res.skippedLockedCount }));
      } else if (res.deletedCount > 0 && res.errorCount > 0) {
        toast.warning(t('bulk_delete_partial_error', { deleted: res.deletedCount, errors: res.errorCount }));
      } else if (res.deletedCount > 0) {
        toast.success(t('bulk_delete_success', { count: res.deletedCount }));
      } else if (res.skippedLockedCount > 0) {
        toast.error(t('bulk_delete_all_locked', { skipped: res.skippedLockedCount }));
      } else if (res.errorCount > 0) {
        toast.error(t('bulk_delete_failed'));
      }
      if (res.deletedCount > 0) {
        setSelectedIds(new Set());
      }
    } catch {
      toast.error(t('bulk_delete_failed'));
    } finally {
      setIsBulkWorking(false);
    }
  }, [effectiveSelectedIds, isBulkWorking, bulkDeleteTrades, t]);

  const totalPages = Math.max(1, Math.ceil(filteredTrades.length / pageSize));
  if (currentPage > totalPages) setCurrentPage(totalPages);
  const paginatedTrades = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredTrades.slice(start, start + pageSize);
  }, [filteredTrades, currentPage, pageSize]);

  const handleResetFilters = () => {
    setSearchQuery("");
    setFilterResult("All");
    setFilterSession("All");
    setFilterMistake("All");
    setFilterTimeframe("all");
    setCurrentPage(1);
  };

  useEffect(() => {
    fetchPreferences();
  }, [fetchPreferences]);

  // Pre-fill a new trade from URL parameters
  // null on first mount, so a deep link (Quick Log "detailed" from another page) opens the Drawer too.
  const [prevParamsKey, setPrevParamsKey] = useState<string | null>(null);
  const currentParamsKey = searchParams.toString();
  if (currentParamsKey !== prevParamsKey) {
    setPrevParamsKey(currentParamsKey);
    if (searchParams.get("newTrade") === "true" || searchParams.get("action") === "new") {
      const qAsset = searchParams.get("asset");
      const qLot = searchParams.get("lotSize");
      const qRisk = searchParams.get("riskAmount");
      setInitialTradeData({
        asset: qAsset || undefined,
        lotSize: qLot ? parseFloat(qLot) : undefined,
        riskAmount: qRisk ? parseFloat(qRisk) : undefined,
      });
      setTradeToEdit(null);
      setIsAdding(true);
    }
  }

  const handleOpenAdd = useCallback(() => {
    setTradeToEdit(null);
    setInitialTradeData(undefined);
    setIsAdding(true);
  }, []);

  const handleExportCsv = useCallback(() => {
    if (!activeAccount || filteredTrades.length === 0) {
      toast.info(t("export_csv_empty"));
      return;
    }
    const csv = exportTradesToCsv(filteredTrades);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const slug = activeAccount.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "trades";
    const link = document.createElement("a");
    link.href = url;
    link.download = `tradenote-${slug}-${format(new Date(), "yyyy-MM-dd")}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success(t("export_csv_success", { count: filteredTrades.length }));
  }, [activeAccount, filteredTrades, t]);

  // P7 A: the global `N` hotkey lives only in Header.tsx (opens Quick Log once).

  // Handle URL query params (e.g. ?view=calendar, ?search=...)
  useEffect(() => {
    const timer = setTimeout(() => {
      const view = searchParams?.get("view");
      if (view === "calendar") {
        setViewMode("calendar");
      } else if (view === "table") {
        setViewMode("table");
      }

      const search = searchParams?.get("search");
      if (search) {
        setSearchQuery(search);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [searchParams]);

  const handleDelete = async (id: string) => {
    setDeletingIds(ids => new Set(ids).add(id));
    try {
      await deleteTrade(id);
      toast.success(t('trade_deleted'));
    } catch (err) {
      if (err instanceof HardStopError) {
        toast.error(tHardStop('deleteBlocked'));
      } else {
        toast.error(t('failed_to_delete'));
      }
    } finally {
      setDeletingIds(ids => {
        const next = new Set(ids);
        next.delete(id);
        return next;
      });
    }
  };

  if (!activeAccount) {
    return (
      <div className="flex h-full items-center justify-center">
        <motion.div 
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          className="text-center py-20 bg-gray-900/50 backdrop-blur-md p-10 rounded-2xl border border-gray-800"
        >
          <h2 className="text-xl font-semibold text-white">{t('no_active_account')}</h2>
          <p className="mt-2 text-gray-400">{t('please_go_accounts')}</p>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      <TradesLoadBanner />
      <div className="flex items-center justify-between">
        <motion.div initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }}>
          <h2 className="text-3xl font-bold tracking-tight text-white">
            {t('trade_journal')}
          </h2>
          <p className="mt-1 text-sm text-gray-400">
            {t('active_account')}: <span className="font-semibold text-green-400">{activeAccount.name}</span>
          </p>
        </motion.div>
        <div className="flex flex-wrap items-center gap-2.5">
          {/* View Mode Toggle: Bảng Lệnh <-> Lịch PnL */}
          <div className="flex items-center bg-gray-950/80 border border-white/10 rounded-xl p-1 shadow-inner">
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={clsx(
                "flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer",
                viewMode === "table"
                  ? "bg-blue-600 text-white shadow-sm"
                  : "text-gray-400 hover:text-white"
              )}
            >
              <AlignJustify className="w-3.5 h-3.5" />
              <span>{t('view_list')}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("calendar")}
              className={clsx(
                "flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer",
                viewMode === "calendar"
                  ? "bg-blue-600 text-white shadow-sm"
                  : "text-gray-400 hover:text-white"
              )}
            >
              <CalendarIcon className="w-3.5 h-3.5" />
              <span>{t('view_calendar')}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setIsImportOpen(true)}
            data-testid="journal-import-csv-btn"
            className="inline-flex items-center gap-1.5 rounded-lg bg-white/5 border border-white/10 px-3 py-2 text-xs font-semibold text-gray-200 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5 text-blue-400" aria-hidden="true" />
            <span className="hidden sm:inline">{t("import_csv")}</span>
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredTrades.length === 0}
            data-testid="journal-export-csv-btn"
            className="inline-flex items-center gap-1.5 rounded-lg bg-white/5 border border-white/10 px-3 py-2 text-xs font-semibold text-gray-200 hover:bg-white/10 hover:text-white transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Download className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            <span className="hidden sm:inline">{t("export_csv")}</span>
          </button>

          <motion.button
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            onClick={handleOpenAdd}
            className="inline-flex items-center gap-1.5 rounded-xl bg-green-600/20 border border-green-500/50 px-3.5 py-2 text-xs sm:text-sm font-semibold text-green-400 shadow-[0_0_15px_rgba(22,163,74,0.2)] hover:bg-green-600 hover:text-white transition-all cursor-pointer"
          >
            <PlusCircle className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">{t('log_new_trade')}</span>
            <span className="sm:hidden">{t('btn_new_trade_short')}</span>
            <kbd className="hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-mono bg-green-950/60 border border-green-500/40 rounded text-green-300">N</kbd>
          </motion.button>
        </div>
      </div>

      <TradeSlideOverDrawer
        isOpen={isAdding}
        onClose={() => {
          setIsAdding(false);
          setTradeToEdit(null);
        }}
        onSaved={() => {
          setIsAdding(false);
          setTradeToEdit(null);
        }}
        tradeToEdit={tradeToEdit}
        initialData={initialTradeData}
      />

      {accountTrades.length === 0 ? (
        <EmptyState 
          title={t('no_trades_recorded')}
          description={t('start_journaling_description') || "Start recording your trades to analyze your performance and improve your strategy over time."}
          actionLabel={t('add_new_trade')}
          onAction={() => setIsAdding(true)}
        />
      ) : (
        <div className="space-y-4">

          {/* Daily Loss Warning Banner */}
          {dailyLossRule && (dailyLossRule.isWarning || dailyLossRule.isBreached) && (
            <div className={clsx(
              "p-4 rounded-2xl border flex items-center justify-between gap-3 shadow-lg",
              dailyLossRule.isBreached
                ? "bg-rose-500/15 border-rose-500/40 text-rose-300"
                : "bg-amber-500/15 border-amber-500/40 text-amber-300"
            )}>
              <div className="flex items-center gap-3">
                <div className={clsx(
                  "p-2 rounded-xl shrink-0",
                  dailyLossRule.isBreached ? "bg-rose-500/20 text-rose-400" : "bg-amber-500/20 text-amber-400"
                )}>
                  {dailyLossRule.isBreached ? <Lock className="w-5 h-5" /> : <AlertTriangle className="w-5 h-5" />}
                </div>
                <div>
                  <h4 className="font-bold text-sm text-white flex items-center gap-2">
                    {dailyLossRule.isBreached
                      ? t('hard_stop_breach_title')
                      : t('hard_stop_warn_title')}
                    {dailyLossRule.isBreached && dailyLossRule.enableHardStop && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] bg-rose-500 text-white font-bold uppercase">
                        Hard Stop Active
                      </span>
                    )}
                  </h4>
                  <p className="text-xs opacity-90 mt-0.5">
                    {t('hard_stop_loss_details', {
                      current: fmt.money(dailyLossRule.currentLoss, { decimals: 0, withSymbol: false }),
                      limit: fmt.money(dailyLossRule.maxLossLimit, { decimals: 0, withSymbol: false }),
                      percent: dailyLossRule.lossPercent,
                    })}
                    {dailyLossRule.isBreached && dailyLossRule.enableHardStop && t('hard_stop_lock_notice')}
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Multi-dimensional Toolbar */}
          <div className="bg-gray-900/40 backdrop-blur-md p-4 rounded-2xl border border-white/5 space-y-3">
            <div className="flex flex-col md:flex-row gap-3">
              {/* Search by Symbol */}
              <div className="flex-1 relative">
                <input 
                  type="text" 
                  placeholder={t('search_symbol_placeholder')} 
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500 transition-shadow"
                />
              </div>

              {/* Timeframe Filter */}
              <div className="relative">
                <select 
                  value={filterTimeframe}
                  onChange={(e) => setFilterTimeframe(e.target.value)}
                  className="w-full md:w-auto bg-gray-900 border border-white/10 rounded-xl px-3 py-2 pr-8 text-xs font-semibold text-white focus:outline-none focus:ring-2 focus:ring-blue-500 appearance-none cursor-pointer"
                >
                  <option value="all">{t('filter_time_all')}</option>
                  <option value="today">{t('filter_time_today')}</option>
                  <option value="week">{t('filter_time_week')}</option>
                  <option value="month">{t('filter_time_month')}</option>
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-gray-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>

              {/* Result Filter */}
              <div className="relative">
                <select 
                  value={filterResult}
                  onChange={(e) => setFilterResult(e.target.value)}
                  className="w-full md:w-auto bg-gray-900 border border-white/10 rounded-xl px-3 py-2 pr-8 text-xs font-semibold text-white focus:outline-none focus:ring-2 focus:ring-blue-500 appearance-none cursor-pointer"
                >
                  <option value="All">{t('filter_res_all')}</option>
                  <option value="Win">{t('filter_res_win')}</option>
                  <option value="Loss">{t('filter_res_loss')}</option>
                  <option value="Break Even">{t('filter_res_be')}</option>
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-gray-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>

              {/* Session Filter */}
              <div className="relative">
                <select 
                  value={filterSession}
                  onChange={(e) => setFilterSession(e.target.value)}
                  className="w-full md:w-auto bg-gray-900 border border-white/10 rounded-xl px-3 py-2 pr-8 text-xs font-semibold text-white focus:outline-none focus:ring-2 focus:ring-blue-500 appearance-none cursor-pointer"
                >
                  <option value="All">{t('filter_session_all')}</option>
                  {SESSIONS.map(s => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-gray-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>

              {/* Mistake Filter */}
              <div className="relative">
                <select
                  aria-label={t('filter_mistake_all')}
                  value={filterMistake}
                  onChange={(e) => setFilterMistake(e.target.value)}
                  className="w-full md:w-auto bg-gray-900 border border-white/10 rounded-lg px-3 py-2 pr-8 text-xs font-semibold text-white focus:outline-none focus:ring-2 focus:ring-blue-500 appearance-none cursor-pointer"
                >
                  <option value="All">{t('filter_mistake_all')}</option>
                  {availableMistakes.map(m => (
                    <option key={m} value={m}>{tTag(m)}</option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-gray-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>

              {/* Reset Button */}
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 text-xs font-semibold border border-rose-500/20 transition-all cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  {t('filter_reset')}
                </button>
              )}
            </div>

            {estimatedOnly && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                <span>{tRisk("filterActive")}</span>
                <Link href="/journal" className="font-semibold underline underline-offset-2 hover:text-amber-100">
                  {tRisk("clearFilter")}
                </Link>
              </div>
            )}

            {/* Filter Stats Badge */}
            <div className="flex items-center justify-between text-xs text-gray-400 pt-2 border-t border-white/5">
              <span>
                {t('showing_trades', { filtered: filteredTrades.length, total: accountTrades.length })}
              </span>
              <div className="flex items-center gap-3 font-mono">
                {(() => {
                  const pnlSum = filteredTrades.reduce((acc, t) => acc + t.pnl, 0);
                  // P7 (winrate-display-sweep): single win rate from @/lib/stats (break-even excluded).
                  const winRate = Math.round(statsWinRate(filteredTrades));
                  return (
                    <>
                      <span>{t('net_pnl_label')}: <strong className={pnlSum >= 0 ? "text-emerald-400" : "text-rose-400"}>{fmt.money(pnlSum, { sign: "always" })}</strong></span>
                      <span>{t('win_rate_label')}: <strong className="text-white">{winRate}%</strong></span>
                    </>
                  );
                })()}
              </div>
            </div>
          </div>

          {filteredTrades.length === 0 ? (
             <div className="text-center py-10 bg-white/5 rounded-2xl border border-white/5">
               <p className="text-sm text-gray-400">{t('no_filter_matches')}</p>
             </div>
          ) : (
          <>
            {viewMode === "calendar" ? (
              <JournalCalendarView
                calendarDate={calendarDate}
                setCalendarDate={setCalendarDate}
                selectedCalendarDate={selectedCalendarDate}
                setSelectedCalendarDate={setSelectedCalendarDate}
                trades={accountTrades}
                onSelectTrade={(trade) => setSelectedTradeId(trade.id)}
                onSwitchToTable={() => setViewMode("table")}
                tz={tradingDay.tz}
                resetOverride={resetOverride}
              />
            ) : (
              /* Compact table with optional bulk actions; compact columns below sm, no sideways scroll */
              <>
                {effectiveSelectedIds.size > 0 && (
                  <div
                    data-testid="journal-bulk-toolbar"
                    className="bg-gray-900/90 border border-blue-500/30 rounded-lg px-3.5 py-2.5 flex flex-wrap items-center gap-2.5 shadow-md"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        data-testid="journal-bulk-count"
                        className="inline-flex items-center gap-1.5 rounded-md bg-blue-500/15 border border-blue-500/30 px-2 py-1 text-xs font-semibold text-blue-300 tabular-nums"
                      >
                        {isBulkWorking && <Loader2 className="w-3 h-3 animate-spin" />}
                        {isBulkWorking ? t('bulk_working') : t('bulk_selected_count', { count: effectiveSelectedIds.size })}
                      </span>
                      <button
                        type="button"
                        onClick={clearSelection}
                        disabled={isBulkWorking}
                        data-testid="journal-bulk-clear"
                        className="px-2 py-1 rounded-md text-xs font-medium text-gray-400 hover:text-white hover:bg-white/5 transition-colors disabled:opacity-40 cursor-pointer"
                      >
                        {t('bulk_clear')}
                      </button>
                    </div>

                    <div className="h-4 w-px bg-white/10 hidden sm:block" />

                    {/* Bulk Mistake */}
                    <div className="relative">
                      <select
                        aria-label={t('bulk_set_mistake')}
                        data-testid="journal-bulk-mistake-select"
                        value=""
                        disabled={isBulkWorking}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val) void handleBulkUpdate({ mistake: val });
                        }}
                        className="bg-gray-950 border border-white/10 rounded-lg px-2.5 py-1.5 pr-7 text-xs font-semibold text-white focus:outline-none focus:ring-2 focus:ring-blue-500 appearance-none cursor-pointer disabled:opacity-40"
                      >
                        <option value="">{t('bulk_set_mistake')}</option>
                        {bulkMistakeOptions.map((m) => (
                          <option key={m} value={m}>{tTag(m)}</option>
                        ))}
                      </select>
                      <ChevronDown className="w-3.5 h-3.5 text-gray-400 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>

                    {/* Bulk Emotion */}
                    <div className="relative">
                      <select
                        aria-label={t('bulk_set_emotion')}
                        data-testid="journal-bulk-emotion-select"
                        value=""
                        disabled={isBulkWorking}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val) void handleBulkUpdate({ emotion: val });
                        }}
                        className="bg-gray-950 border border-white/10 rounded-lg px-2.5 py-1.5 pr-7 text-xs font-semibold text-white focus:outline-none focus:ring-2 focus:ring-blue-500 appearance-none cursor-pointer disabled:opacity-40"
                      >
                        <option value="">{t('bulk_set_emotion')}</option>
                        {bulkEmotionOptions.map((em) => (
                          <option key={em} value={em}>{tTag(em)}</option>
                        ))}
                      </select>
                      <ChevronDown className="w-3.5 h-3.5 text-gray-400 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>

                    {/* Bulk Risk ($) */}
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        step="any"
                        min="0"
                        inputMode="decimal"
                        value={bulkRiskInput}
                        disabled={isBulkWorking}
                        onChange={(e) => setBulkRiskInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void handleBulkRiskApply();
                          }
                        }}
                        placeholder={t('bulk_risk_placeholder')}
                        aria-label={t('bulk_risk_aria')}
                        data-testid="journal-bulk-risk-input"
                        className="w-24 bg-gray-950 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs font-mono text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-40 tabular-nums"
                      />
                      {hasAccount1R && account1RInput && (
                        <button
                          type="button"
                          disabled={isBulkWorking}
                          data-testid="journal-bulk-risk-1r"
                          onClick={() => setBulkRiskInput(account1RInput)}
                          className="px-2 py-1.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-xs font-mono font-semibold text-emerald-300 transition-colors disabled:opacity-40 cursor-pointer"
                        >
                          {t('bulk_risk_1r_chip', { amount: fmt.money(Number(account1RInput), { decimals: 0 }) })}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBulkWorking || bulkRiskInput.trim() === ""}
                        data-testid="journal-bulk-risk-apply"
                        onClick={() => void handleBulkRiskApply()}
                        className="px-2.5 py-1.5 rounded-lg bg-blue-600/25 hover:bg-blue-600/40 border border-blue-500/40 text-xs font-semibold text-blue-200 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                      >
                        {t('bulk_risk_apply')}
                      </button>
                      <button
                        type="button"
                        disabled={isBulkWorking}
                        data-testid="journal-bulk-risk-clear"
                        onClick={() => void handleBulkUpdate({ riskAmount: null })}
                        className="px-2 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-medium text-gray-300 hover:text-white transition-colors disabled:opacity-40 cursor-pointer"
                      >
                        {t('bulk_risk_clear')}
                      </button>
                    </div>

                    {/* Bulk Delete */}
                    <button
                      type="button"
                      onClick={() => setPendingBulkDelete(true)}
                      disabled={isBulkWorking}
                      data-testid="journal-bulk-delete-btn"
                      className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 px-2.5 py-1.5 text-xs font-semibold text-rose-300 transition-colors disabled:opacity-40 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {t('bulk_delete_btn', { count: effectiveSelectedIds.size })}
                    </button>
                  </div>
                )}

                <div className="bg-gray-900/40 backdrop-blur-md rounded-2xl border border-white/5 overflow-x-auto shadow-2xl">
                  <table className="table-fixed w-full sm:min-w-[640px] divide-y divide-white/5">
                    <thead className="bg-gray-950/90 backdrop-blur-xl sticky top-0 z-20 shadow-md">
                      <tr>
                        <th scope="col" className="w-8 sm:w-[5%] py-3 pl-3 sm:pl-4 pr-1 text-left">
                          <input
                            ref={headerCheckboxRef}
                            type="checkbox"
                            checked={allFilteredSelected}
                            onChange={toggleSelectAllFiltered}
                            aria-label={allFilteredSelected ? t('bulk_deselect_all') : t('bulk_select_all')}
                            data-testid="journal-select-all"
                            className="h-4 w-4 rounded border-white/20 bg-white/5 text-blue-500 focus:ring-blue-500 focus:ring-offset-0 cursor-pointer accent-blue-500"
                          />
                        </th>
                        <th scope="col" className="w-[52px] sm:w-[15%] py-3 px-1 sm:px-2 text-left text-xs font-semibold text-gray-400 uppercase tracking-wider"><span className="sr-only sm:not-sr-only">{t('col_time_session')}</span></th>
                        <th scope="col" className="sm:w-[30%] px-1 sm:px-3 py-3 text-left text-xs font-semibold text-gray-400 uppercase tracking-wider"><span className="sr-only sm:not-sr-only">{t('col_asset')}</span></th>
                        <th scope="col" className="w-24 sm:w-[20%] px-1 sm:px-3 py-3 text-left text-xs font-semibold text-gray-400 uppercase tracking-wider"><span className="sr-only sm:not-sr-only">{t('col_result_pnl_r')}</span></th>
                        <th scope="col" className="w-[66px] sm:w-[30%] py-3 pl-0 pr-1 sm:pl-3 sm:pr-5 text-left text-xs font-semibold text-gray-400 uppercase tracking-wider"><span className="sr-only sm:not-sr-only">{t('col_discipline_tags')}</span></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5 bg-transparent">
                      <AnimatePresence>
                        {paginatedTrades.map((trade) => {
                          const isBreakEven = trade.result === "Break Even" || trade.pnl === 0;
                          const isSelected = effectiveSelectedIds.has(trade.id);
                          return (
                          <motion.tr 
                            key={trade.id}
                            initial={{ opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, x: -20 }}
                            onClick={() => setSelectedTradeId(trade.id)}
                            className={clsx(
                              "border-b border-white/[0.06] hover:bg-white/[0.04] transition-colors group cursor-pointer",
                              isSelected && "bg-blue-500/[0.08]"
                            )}
                          >
                          {/* 0. Multi-select Checkbox */}
                          <td
                            className="py-3 pl-3 sm:pl-4 pr-1"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleSelectTrade(trade.id)}
                              onClick={(e) => e.stopPropagation()}
                              aria-label={t('bulk_select_trade', { asset: trade.asset })}
                              data-testid={`journal-select-row-${trade.id}`}
                              className="h-4 w-4 rounded border-white/20 bg-white/5 text-blue-500 focus:ring-blue-500 focus:ring-offset-0 cursor-pointer accent-blue-500"
                            />
                          </td>

                          {/* 1. Thời Gian & Phiên (15%) */}
                          <td className="py-3 px-1 sm:px-2 text-sm">
                            <div className="flex flex-col gap-1">
                              <span className="text-xs font-semibold text-gray-300">
                                {fmt.dateTime(trade.date, tradingDay.tz ?? "")}
                              </span>
                              {trade.session ? (
                                <span className={clsx("hidden sm:inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium border w-fit", getSessionBadgeColor(trade.session))}>
                                  {trade.session}
                                </span>
                              ) : (
                                <span className={clsx("hidden sm:inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium border w-fit", getSessionBadgeColor(detectSession(trade.date)))}>
                                  {detectSession(trade.date)}
                                </span>
                              )}
                            </div>
                          </td>

                          {/* 2. Lệnh & Setup (32%) */}
                          <td className="py-3 px-1 sm:px-3 text-sm">
                            <div className="flex flex-col gap-1">
                              <div className="flex items-center gap-2">
                                {(() => {
                                  const assetStyle = getAssetBadgeStyle(trade.asset);
                                  return (
                                    // No onClick: the click (mouse or keyboard) bubbles to the row, which opens details.
                                    <button
                                      type="button"
                                      aria-label={t('open_trade_details', { asset: trade.asset, date: fmt.dateTime(trade.date, tradingDay.tz ?? "") })}
                                      className={clsx(
                                        "inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg text-xs font-black font-mono tracking-tight border shadow-2xs cursor-pointer",
                                        assetStyle.bg, assetStyle.text, assetStyle.border
                                      )}
                                    >
                                      <span className={clsx("w-1.5 h-1.5 rounded-full shrink-0", assetStyle.dot)} />
                                      {trade.asset}
                                    </button>
                                  );
                                })()}
                                <span className="hidden sm:inline text-xs font-medium text-gray-400 font-mono">({trade.lotSize}L)</span>
                                {trade.side && (
                                  <span className={clsx(
                                    "hidden sm:inline-flex items-center rounded-md px-1.5 py-0.5 text-xs font-bold border",
                                    trade.side === "Long"
                                      ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-300"
                                      : "bg-rose-500/15 border-rose-500/30 text-rose-300"
                                  )}>
                                    {trade.side === "Long" ? t('side_long') : t('side_short')}
                                  </span>
                                )}
                                <span className="hidden sm:contents"><EstimatedRiskBadge trade={trade} /></span>
                              </div>
                              <div className="hidden sm:flex flex-wrap gap-1 items-center">
                                {trade.screenshotPath && (
                                  <span title={t('has_screenshot')} className="inline-flex items-center gap-0.5 rounded-md bg-sky-500/15 border border-sky-500/30 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                                    <ImageIcon className="w-3 h-3" />
                                  </span>
                                )}
                                {trade.notes && trade.notes.trim().length > 0 && (
                                  <span title={t('has_notes')} className="inline-flex items-center gap-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                                    <FileText className="w-3 h-3" />
                                  </span>
                                )}
                              </div>
                            </div>
                          </td>

                          {/* 3. Kết Quả (PnL & R) (20%) */}
                          <td className="py-3 px-1 sm:px-3 text-sm font-bold">
                            {isBreakEven ? (
                              <div className="flex flex-col gap-1 items-start">
                                <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-zinc-800/90 border border-zinc-700 text-zinc-200 font-mono text-xs font-bold shadow-xs">
                                  <span className="hidden sm:inline text-[9px] px-1 py-0.2 rounded bg-zinc-700/80 text-zinc-300 font-bold uppercase tracking-wider">{t('badge_be')}</span>
                                  <span>{fmt.money(0)}</span>
                                </div>
                                <span className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border border-zinc-700/60 bg-zinc-800/40 text-zinc-400 tabular-nums">
                                  0.00R
                                </span>
                              </div>
                            ) : (
                              <div className="flex flex-col gap-0.5">
                                <span className={clsx(
                                  "text-xs sm:text-sm font-black tracking-tight font-mono tabular-nums",
                                  trade.pnl > 0 ? 'text-emerald-400' : 'text-rose-400'
                                )}>
                                  {fmt.money(trade.pnl, { sign: "always" })}
                                </span>
                                {trade.rMultiple != null && (
                                  <span className={clsx(
                                    "text-[10px] font-mono font-bold px-1.5 py-0.5 rounded w-fit border tabular-nums",
                                    trade.rMultiple > 0 ? "text-emerald-400 bg-emerald-500/10 border-emerald-500/30" :
                                    "text-rose-400 bg-rose-500/10 border-rose-500/30"
                                  )}>
                                    {trade.rMultiple > 0 ? `+${trade.rMultiple.toFixed(2)}R` : `${trade.rMultiple.toFixed(2)}R`}
                                  </span>
                                )}
                                {((trade.fee ?? 0) !== 0 || (trade.funding ?? 0) !== 0) && (
                                  <span className="hidden sm:inline text-xs font-mono text-gray-400 tabular-nums">
                                    {(trade.fee ?? 0) !== 0 && t('cost_fee_short', { amount: fmt.money(-(trade.fee ?? 0), { sign: "always" }) })}
                                    {(trade.fee ?? 0) !== 0 && (trade.funding ?? 0) !== 0 ? " · " : ""}
                                    {(trade.funding ?? 0) !== 0 && t('cost_funding_short', { amount: fmt.money(trade.funding ?? 0, { sign: "always" }) })}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>

                          {/* 4. Kỷ Luật & Thẻ (32%) - Lồng nút Xóa & Sửa ở góc phải */}
                          <td className="py-3 pl-0 pr-1 sm:pl-3 sm:pr-5 text-sm">
                            <div className="flex items-center justify-end sm:justify-between gap-2">
                              <div className="hidden sm:flex flex-wrap gap-1.5 items-center flex-1 min-w-0">
                                <span className="inline-flex items-center rounded-md bg-purple-500/10 border border-purple-500/20 px-2 py-0.5 text-[11px] font-medium text-purple-300">
                                  {tTag(trade.emotion)}
                                </span>
                                {trade.mistake && trade.mistake !== "None" && trade.mistake !== UNRATED && (
                                  <span className="inline-flex items-center rounded-md bg-orange-500/10 border border-orange-500/20 px-2 py-0.5 text-[11px] font-medium text-orange-400">
                                    {tTag(trade.mistake)}
                                  </span>
                                )}
                                <UnratedMistakeTag trade={trade} />
                                <AutoMistakeBadges kinds={autoMistakes?.byTrade.get(trade.id)} />
                                {trade.confluences?.slice(0, 2).map(c => (
                                  <span key={c} className="inline-flex items-center rounded-md bg-indigo-500/10 border border-indigo-500/20 px-2 py-0.5 text-[10px] font-medium text-indigo-300">
                                    {tTag(c)}
                                  </span>
                                ))}
                              </div>
                              <div className="flex items-center gap-1 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setTradeToEdit(trade);
                                    setIsAdding(true);
                                  }}
                                  className="text-gray-400 hover:text-blue-400 p-1.5 hover:bg-blue-500/10 rounded-lg cursor-pointer transition-colors"
                                  title={t('edit_trade')}
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                                <button 
                                  type="button" 
                                  onClick={(e) => { e.stopPropagation(); setPendingDelete(trade); }} 
                                  disabled={hardStop.isLockedDay(trade.date) || deletingIds.has(trade.id)}
                                  className="text-gray-400 hover:text-red-400 p-1.5 hover:bg-red-500/10 rounded-lg cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                                  title={hardStop.isLockedDay(trade.date) ? tHardStop('deleteBlocked') : t('delete_trade_tip')}
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                          </td>
                        </motion.tr>
                        );
                      })}
                      </AnimatePresence>
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {/* Pagination Controls */}
            {totalPages > 1 && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-5 py-4 bg-gray-900/50 backdrop-blur-md rounded-2xl border border-white/5 text-xs text-gray-400">
                <div className="flex items-center gap-2">
                  {t('pagination_showing', { start: (currentPage - 1) * pageSize + 1, end: Math.min(currentPage * pageSize, filteredTrades.length), total: filteredTrades.length })}
                  <TradesLoadBanner compact />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-gray-800 bg-gray-950/80 text-gray-300 hover:text-white hover:bg-gray-800 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    {t('pagination_prev')}
                  </button>
                  <div className="px-3 py-1 rounded-lg bg-white/5 border border-white/5 font-mono text-xs">
                    {t('pagination_page')} <strong className="text-white">{currentPage}</strong> / {totalPages}
                  </div>
                  <button
                    type="button"
                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                    disabled={currentPage === totalPages}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-gray-800 bg-gray-950/80 text-gray-300 hover:text-white hover:bg-gray-800 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                  >
                    {t('pagination_next')}
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </>
          )}
        </div>
      )}

      <TradeDetailsModal
        isOpen={selectedTrade !== null}
        onClose={() => setSelectedTradeId(null)}
        trade={selectedTrade}
        onEdit={(trade) => {
          setSelectedTradeId(null);
          setTradeToEdit(trade);
          setIsAdding(true);
        }}
      />

      <ImportTradesModal
        isOpen={isImportOpen}
        onClose={() => setIsImportOpen(false)}
      />

      <Modal
        open={pendingBulkDelete}
        onClose={() => setPendingBulkDelete(false)}
        role="alertdialog"
        size="sm"
        initialFocusRef={cancelBulkDeleteRef}
        title={t('bulk_delete_confirm_title', { count: effectiveSelectedIds.size })}
        description={
          selectedLockedCount > 0
            ? `${t('bulk_delete_confirm_desc')} ${t('bulk_delete_confirm_locked_note', { locked: selectedLockedCount })}`
            : t('bulk_delete_confirm_desc')
        }
        footer={
          <>
            <Button ref={cancelBulkDeleteRef} onClick={() => setPendingBulkDelete(false)}>
              {tCommon('cancel')}
            </Button>
            <Button
              variant="danger"
              data-testid="journal-bulk-delete-confirm"
              onClick={() => void handleBulkDeleteConfirm()}
            >
              {tCommon('delete')}
            </Button>
          </>
        }
      />

      <Modal
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        role="alertdialog"
        size="sm"
        initialFocusRef={cancelDeleteRef}
        title={tCommon('confirm_delete')}
        description={pendingDelete ? `${pendingDelete.asset} · ${fmt.dateTime(pendingDelete.date, tradingDay.tz ?? "")}` : undefined}
        footer={
          <>
            <Button ref={cancelDeleteRef} onClick={() => setPendingDelete(null)}>
              {tCommon('cancel')}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (pendingDelete) handleDelete(pendingDelete.id);
                setPendingDelete(null);
              }}
            >
              {tCommon('delete')}
            </Button>
          </>
        }
      />
    </div>
  );
}

export default function JournalPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-gray-500">Loading Journal...</div>}>
      <JournalContent />
    </Suspense>
  );
}
