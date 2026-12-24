"use client";

import React, { useCallback, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Upload, FileSpreadsheet, AlertTriangle, X } from "lucide-react";
import { toast } from "sonner";
import { Modal, Button } from "@/components/ui";
import { getActiveAccounts, useAccountStore, type Account } from "@/store/useAccountStore";
import { useTradeStore, type ImportTradesResult } from "@/store/useTradeStore";
import { useTradingDay } from "@/hooks/useTradingDay";
import {
  buildPreviewRows,
  defaultTarget,
  isMultiAccount,
  rememberTarget,
  summarizeSourceAccounts,
} from "@/lib/csvImport/importPlan";
import { ImportPreviewTable } from "@/components/import/ImportPreviewTable";
import { SourceAccountMapping } from "@/components/import/SourceAccountMapping";
import { useImportHistory } from "@/components/import/useImportHistory";
import type { ExistingTrade } from "@/lib/csvImport/duplicates";
import { useFormOverlayRegistration } from "@/store/useFormOverlayStore";
import { useFormat } from "@/lib/useFormat";
import { resolveRisk, suggestedRiskInput } from "@/lib/risk";
import { accountResetOverride } from "@/lib/propRisk";
import { fallbackTimeZone, resolveZone } from "@/lib/tradingDay";
import { defaultSourceTimeZone, ImportSourceOptions, saveSourceTimeZone } from "@/components/ImportSourceOptions";
import {
  CSV_ADAPTER_IDS,
  detectCsvAdapter,
  detectImportAccountMismatch,
  inferGenericMapping,
  parseCsv,
  parseCsvImport,
  summarizeTotals,
  type CsvAdapterId,
  type GenericColumnMapping,
} from "@/lib/csvImport";

export interface ImportTradesModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const isBulenoxAccount = (account: Account | null) =>
  /\bbulenox\b/i.test(`${account?.name ?? ""} ${account?.type ?? ""}`);

const GENERIC_FIELDS: Array<{ key: keyof GenericColumnMapping; labelKey: string }> = [
  { key: "date", labelKey: "col_date" },
  { key: "asset", labelKey: "col_asset" },
  { key: "netPnl", labelKey: "col_net_pnl" },
  { key: "grossPnl", labelKey: "col_gross_pnl" },
  { key: "side", labelKey: "col_side" },
  { key: "lotSize", labelKey: "col_lot_size" },
  { key: "fee", labelKey: "col_fee" },
  { key: "funding", labelKey: "col_funding" },
  { key: "riskAmount", labelKey: "col_risk" },
  { key: "notes", labelKey: "col_notes" },
  { key: "externalId", labelKey: "col_external_id" },
];

export function ImportTradesModal({ isOpen, onClose }: ImportTradesModalProps) {
  const t = useTranslations("CsvImport");
  const fmt = useFormat();
  useFormOverlayRegistration("import-trades", isOpen);

  const { accounts, activeAccountId } = useAccountStore();
  // Archived accounts (e.g. after a Bulenox Reset) are never import targets.
  const activeAccounts = useMemo(() => getActiveAccounts(accounts), [accounts]);
  const { importTrades } = useTradeStore();
  const tradingDay = useTradingDay();
  const userTz = tradingDay.tz;

  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === activeAccountId) ?? null,
    [accounts, activeAccountId],
  );
  const oneR = useMemo(
    () => (activeAccount ? resolveRisk({ tradeRisk: null, account: activeAccount, suggestFromAccount: true }).amount : null),
    [activeAccount],
  );

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [rawText, setRawText] = useState<string | null>(null);
  const [selectedAdapter, setSelectedAdapter] = useState<CsvAdapterId | "auto">("auto");
  const [columnMapping, setColumnMapping] = useState<Partial<GenericColumnMapping>>({});
  const [isDragging, setIsDragging] = useState(false);
  const [isImporting, setIsImporting] = useState(false);

  // Owner rule: unchecked by default so CSV trades without Risk default to Unrated (null).
  const [applyDefaultRisk, setApplyDefaultRisk] = useState(false);
  const [customRiskInput, setCustomRiskInput] = useState("");

  const [zoneByAdapter, setZoneByAdapter] = useState<Partial<Record<CsvAdapterId, string>>>({});
  const [bulenoxFees, setBulenoxFees] = useState(true);
  /** Account choices made in this window; the rest come from `defaultTarget`. */
  const [chosenTargets, setChosenTargets] = useState<Record<string, string>>({});
  const [restored, setRestored] = useState<ReadonlySet<string>>(new Set());
  const [session, setSession] = useState(0);

  const toggleRestored = (key: string) =>
    setRestored((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const resetState = () => {
    setChosenTargets({});
    setRestored(new Set());
    setFileName(null);
    setRawText(null);
    setSelectedAdapter("auto");
    setColumnMapping({});
    setZoneByAdapter({});
    setBulenoxFees(true);
    setApplyDefaultRisk(false);
    setCustomRiskInput("");
    setIsDragging(false);
    setIsImporting(false);
  };

  const handleClose = () => {
    if (isImporting) return;
    resetState();
    onClose();
  };

  const loadFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsedHeader = parseCsv(text);
      setFileName(file.name);
      setRawText(text);
      setChosenTargets({});
      setRestored(new Set());
      setSession((n) => n + 1);
      setSelectedAdapter("auto");
      setColumnMapping(inferGenericMapping(parsedHeader.headers));
      setApplyDefaultRisk(false);
      setCustomRiskInput(activeAccount ? suggestedRiskInput(activeAccount) : "");
    } catch {
      toast.error(t("file_read_error"));
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void loadFile(file);
    }
    e.target.value = "";
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      void loadFile(file);
    }
  };

  const effectiveFallbackRisk = useMemo<number | null>(() => {
    if (!applyDefaultRisk) return null;
    const trimmed = customRiskInput.trim().replace(",", ".");
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [applyDefaultRisk, customRiskInput]);

  const fileAdapter = useMemo<CsvAdapterId>(
    () => (selectedAdapter !== "auto" ? selectedAdapter : detectCsvAdapter(rawText ? parseCsv(rawText).headers : [])),
    [rawText, selectedAdapter],
  );
  const sourceTimeZone = zoneByAdapter[fileAdapter] ?? defaultSourceTimeZone(fileAdapter);
  /** One parse with the rules of one target account (none = no fees, no stored IDs). */
  const parseFor = useCallback(
    (target: Account | null, existing: readonly ExistingTrade[], idScope?: (source: string) => string) => {
      if (!rawText) return null;
      return parseCsvImport(rawText, {
        accountId: target?.id ?? "",
        adapter: selectedAdapter,
        fallbackRiskAmount: effectiveFallbackRisk,
        columnMapping,
        sourceTimeZone,
        applyBulenoxFees: isBulenoxAccount(target) && bulenoxFees,
        existingExternalIds: existing.flatMap((tr) =>
          tr.accountId === target?.id && tr.externalId ? [tr.externalId.trim()] : [],
        ),
        idScope,
      });
    },
    [rawText, selectedAdapter, effectiveFallbackRisk, columnMapping, sourceTimeZone, bulenoxFees],
  );

  /** The file as read, before any target account: it tells which source accounts exist. */
  const base = useMemo(() => (activeAccount ? parseFor(null, []) : null), [activeAccount, parseFor]);

  const sourceNames = useMemo(() => summarizeSourceAccounts(base?.trades ?? []), [base]);
  const multi = isMultiAccount(sourceNames);
  const targets = useMemo(
    () =>
      Object.fromEntries(
        sourceNames.map((s) => [s.name, chosenTargets[s.name] ?? defaultTarget(s.name, activeAccounts)]),
      ),
    [sourceNames, chosenTargets, activeAccounts],
  );
  const targetIds = useMemo(() => {
    if (!base || base.trades.length === 0 || !activeAccount) return [];
    if (!multi) return [activeAccount.id];
    return accounts.filter((a) => Object.values(targets).includes(a.id)).map((a) => a.id);
  }, [base, activeAccount, multi, accounts, targets]);
  const history = useImportHistory(targetIds, session);

  /** Each row parsed with the rules of the account it goes to. */
  const parsed = useMemo(() => {
    if (!base || !activeAccount) return null;
    // One source account: identical rows are counted over the whole file, as before.
    if (!multi) return parseFor(activeAccount, history.existing, () => "");

    const byTarget = new Map(
      accounts
        .filter((a) => targetIds.includes(a.id))
        .map((a) => [
          a.id,
          // Sources that share a target share the count, so their equal rows get different IDs.
          parseFor(a, history.existing, (source) => (targets[source] === a.id ? "target" : `source:${source}`))!,
        ]),
    );
    const trades = sourceNames.flatMap(({ name }) =>
      (byTarget.get(targets[name]) ?? base).trades.filter((t) => (t.sourceAccount ?? "") === name),
    );
    return {
      ...base,
      trades,
      totals: summarizeTotals(trades, base.adapter === "better_vest" ? 6 : 2),
      unknownFeeSymbols: [...new Set([...byTarget.values()].flatMap((p) => p.unknownFeeSymbols ?? []))],
    };
  }, [base, activeAccount, multi, accounts, targetIds, targets, sourceNames, history.existing, parseFor]);
  const sources = useMemo(() => summarizeSourceAccounts(parsed?.trades ?? []), [parsed]);
  const takesBulenoxFees = accounts.some((a) => targetIds.includes(a.id) && isBulenoxAccount(a));

  const accountMismatch = useMemo(
    () => (parsed?.accountHint && activeAccount ? detectImportAccountMismatch(parsed.accountHint, activeAccount) : null),
    [parsed, activeAccount],
  );

  const rows = useMemo(() => {
    if (!parsed || !activeAccount) return [];
    return buildPreviewRows({
      trades: parsed.trades,
      targetOf: (trade) => {
        if (!multi) return activeAccount.id;
        const target = targets[trade.sourceAccount ?? ""];
        return targetIds.includes(target) ? target : null;
      },
      existing: history.existing,
      accounts,
      tz: tradingDay.tz ?? fallbackTimeZone(),
    });
  }, [parsed, activeAccount, multi, targets, targetIds, history.existing, accounts, tradingDay.tz]);

  const readyCount = rows.filter(
    (r) => r.status === "new" || (r.status === "manual" && restored.has(r.key)),
  ).length;
  const duplicateCount = rows.filter((r) => r.status === "duplicate").length;
  const skippedManualCount = rows.filter((r) => r.status === "manual" && !restored.has(r.key)).length;

  const handleImport = async () => {
    if (!activeAccount || !parsed || history.status !== "ready" || readyCount === 0) return;
    setIsImporting(true);
    try {
      const res: ImportTradesResult = {
        insertedCount: 0,
        skippedDuplicateCount: 0,
        skippedLockedCount: 0,
        errorCount: 0,
      };
      const failed: string[] = [];
      for (const accountId of targetIds) {
        // Exact duplicates stay in the batch: the store skips and counts them.
        const items = rows
          .filter((r) => r.accountId === accountId && (r.status !== "manual" || restored.has(r.key)))
          .map((r) => ({ ...r.trade, accountId }));
        if (items.length === 0) continue;
        let part: ImportTradesResult;
        try {
          part = await importTrades(accountId, items);
        } catch (err) {
          console.error("[csvImport] import failed:", err);
          part = { insertedCount: 0, skippedDuplicateCount: 0, skippedLockedCount: 0, errorCount: items.length };
        }
        res.insertedCount += part.insertedCount;
        res.skippedDuplicateCount += part.skippedDuplicateCount;
        res.skippedLockedCount += part.skippedLockedCount;
        res.errorCount += part.errorCount;
        if (part.errorCount > 0) failed.push(accounts.find((a) => a.id === accountId)?.name ?? accountId);
      }
      // importTrades adds rows of other accounts to the store list; reload the active account.
      if (targetIds.some((id) => id !== activeAccount.id)) {
        void useTradeStore.getState().fetchTrades(activeAccount.id);
      }
      if (res.errorCount > 0) {
        toast.warning(
          multi
            ? t("toast_accounts_failed", {
                accounts: failed.join(", "),
                inserted: res.insertedCount,
                errors: res.errorCount,
              })
            : t("toast_partial_error", { inserted: res.insertedCount, errors: res.errorCount }),
        );
      } else if (res.insertedCount === 0) {
        toast.info(
          t("toast_nothing_imported", {
            duplicates: res.skippedDuplicateCount,
            locked: res.skippedLockedCount,
          }),
        );
      } else {
        toast.success(
          t("toast_success", {
            inserted: res.insertedCount,
            duplicates: res.skippedDuplicateCount,
            locked: res.skippedLockedCount,
          }),
        );
      }
      if (res.errorCount === 0) {
        resetState();
        onClose();
      }
    } finally {
      setIsImporting(false);
    }
  };

  if (!activeAccount) return null;

  const activeAdapter: CsvAdapterId = parsed?.adapter ?? (selectedAdapter === "auto" ? "generic" : selectedAdapter);
  const csvPlanLabel = accountMismatch
    ? accountMismatch.accountPlan ||
      (accountMismatch.detectedBalance != null
        ? fmt.money(accountMismatch.detectedBalance, { decimals: 0 })
        : accountMismatch.accountName || accountMismatch.detectedFirm || "")
    : "";
  const formattedAccountBalance = fmt.money(activeAccount.initialBalance, { decimals: 0 });

  return (
    <Modal
      open={isOpen}
      onClose={handleClose}
      size="lg"
      title={t("title")}
      description={multi ? t("description_multi") : t("description", { account: activeAccount.name })}
      footer={
        <>
          <Button variant="secondary" onClick={handleClose} disabled={isImporting}>
            {t("btn_cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={handleImport}
            disabled={isImporting || !parsed || history.status !== "ready" || readyCount === 0}
            data-testid="csv-import-submit"
          >
            {isImporting ? t("btn_importing") : t("btn_import", { count: readyCount })}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
          onChange={handleFileChange}
          data-testid="csv-file-input"
          className="hidden"
        />

        {!rawText ? (
          <div
            role="button"
            tabIndex={0}
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-8 text-center transition-colors cursor-pointer ${
              isDragging
                ? "border-accent bg-accent/10"
                : "border-line bg-surface-2/40 hover:border-accent/60 hover:bg-surface-2/70"
            }`}
          >
            <Upload className="h-8 w-8 text-accent" aria-hidden="true" />
            <p className="text-sm font-medium text-ink">{t("drop_prompt")}</p>
            <p className="text-xs text-ink-muted max-w-md">{t("drop_hint")}</p>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Selected File & Adapter Selector */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-2/50 p-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <FileSpreadsheet className="h-5 w-5 text-accent shrink-0" aria-hidden="true" />
                <span className="text-sm font-medium text-ink truncate" data-testid="csv-file-name">
                  {fileName}
                </span>
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-surface-1 px-2.5 py-1 text-xs font-medium text-ink-muted hover:text-ink cursor-pointer"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                {t("change_file")}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label htmlFor="csv-adapter-select" className="text-xs font-medium text-ink-muted">
                    {t("adapter_label")}
                  </label>
                  {selectedAdapter === "auto" && parsed && (
                    <span
                      data-testid="csv-detected-badge"
                      className="rounded-md bg-accent/15 px-2 py-0.5 text-xs font-medium text-accent"
                    >
                      {t("detected_badge")}: {t(`adapter_${parsed.detectedAdapter}`)}
                    </span>
                  )}
                </div>
                <select
                  id="csv-adapter-select"
                  data-testid="csv-adapter-select"
                  value={activeAdapter}
                  onChange={(e) => setSelectedAdapter(e.target.value as CsvAdapterId)}
                  className="w-full rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
                >
                  {CSV_ADAPTER_IDS.map((id) => (
                    <option key={id} value={id}>
                      {t(`adapter_${id}`)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Generic Column Mapping */}
            {activeAdapter === "generic" && parsed && parsed.headers.length > 0 && (
              <div
                data-testid="csv-generic-mapping"
                className="rounded-lg border border-line bg-surface-2/40 p-3 space-y-2.5"
              >
                <p className="text-xs font-semibold text-ink">{t("mapping_title")}</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                  {GENERIC_FIELDS.map(({ key, labelKey }) => (
                    <label key={key} className="space-y-1 block">
                      <span className="text-xs text-ink-muted">{t(labelKey)}</span>
                      <select
                        data-testid={`csv-map-${key}`}
                        value={columnMapping[key] ?? ""}
                        onChange={(e) =>
                          setColumnMapping((prev) => ({
                            ...prev,
                            [key]: e.target.value || undefined,
                          }))
                        }
                        className="w-full rounded-md border border-line bg-surface-1 px-2 py-1.5 text-xs text-ink"
                      >
                        <option value="">{t("mapping_none")}</option>
                        {parsed.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
              </div>
            )}

            <ImportSourceOptions
              time={
                parsed?.zonelessSample
                  ? {
                      zone: sourceTimeZone,
                      sessionZone: resolveZone(accountResetOverride(activeAccount)?.resetTz, userTz),
                      sample: parsed.zonelessSample,
                      onZoneChange: (zone) => {
                        saveSourceTimeZone(fileAdapter, zone);
                        setZoneByAdapter((prev) => ({ ...prev, [fileAdapter]: zone }));
                      },
                    }
                  : null
              }
              fees={
                takesBulenoxFees && parsed?.missingFeeColumn
                  ? {
                      enabled: bulenoxFees,
                      total: rows.reduce(
                        (sum, row) => sum + (row.status === "new" || restored.has(row.key) ? (row.trade.fee ?? 0) : 0),
                        0,
                      ),
                      unknownSymbols: parsed.unknownFeeSymbols ?? [],
                      onToggle: setBulenoxFees,
                    }
                  : null
              }
            />

            {/* Risk Handling (Unrated by default; unchecked opt-in checkbox) */}
            <div className="rounded-lg border border-line bg-surface-2/40 p-3 space-y-2">
              <p className="text-xs text-ink-muted">{t("risk_unrated_notice")}</p>
              <label className="flex items-center gap-2 text-xs font-medium text-ink cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="csv-apply-default-risk"
                  checked={applyDefaultRisk}
                  onChange={(e) => setApplyDefaultRisk(e.target.checked)}
                  className="h-4 w-4 rounded border-line accent-accent"
                />
                <span>{t("apply_default_risk_label")}</span>
              </label>

              {applyDefaultRisk && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <input
                    type="number"
                    min="0"
                    step="any"
                    data-testid="csv-default-risk-input"
                    value={customRiskInput}
                    onChange={(e) => setCustomRiskInput(e.target.value)}
                    placeholder={t("custom_risk_placeholder")}
                    className="w-44 rounded-md border border-line bg-surface-1 px-2.5 py-1.5 text-xs text-ink"
                  />
                  {oneR !== null && oneR > 0 && (
                    <button
                      type="button"
                      data-testid="csv-use-account-1r"
                      onClick={() => setCustomRiskInput(String(oneR))}
                      className="rounded-md border border-accent/40 bg-accent/10 px-2.5 py-1.5 text-xs font-medium text-accent hover:bg-accent/20 cursor-pointer"
                    >
                      {t("use_account_1r", { amount: fmt.money(oneR, { respectPrivacy: false }) })}
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Warnings: Account Mismatch, Vest Open Fills & Hard Stop */}
            {accountMismatch && !multi && (
              <div
                role="alert"
                data-testid="import-account-mismatch-warning"
                className="flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200"
              >
                <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1 min-w-0">
                  <p className="font-semibold text-amber-300">{t("account_mismatch_title")}</p>
                  <p className="text-amber-200/90">
                    {t("account_mismatch_body", {
                      csvPlan: csvPlanLabel,
                      accountName: activeAccount.name,
                      accountBalance: formattedAccountBalance,
                    })}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-amber-100/90">
                    <span className="truncate max-w-full">
                      <span className="text-amber-300/80">{t("account_mismatch_csv_label")}: </span>
                      <span className="font-semibold">{csvPlanLabel}</span>
                    </span>
                    <span>
                      <span className="text-amber-300/80">{t("account_mismatch_target_label")}: </span>
                      <span className="font-semibold">
                        {activeAccount.name} ({formattedAccountBalance})
                      </span>
                    </span>
                  </div>
                </div>
              </div>
            )}

            {parsed && parsed.openFillsCount > 0 && (
              <div
                data-testid="csv-vest-open-warning"
                className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-300"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  {t("vest_open_fills_warning", {
                    count: parsed.openFillsCount,
                    symbols: parsed.openFillsSymbols.join(", "),
                  })}
                </span>
              </div>
            )}

            {multi && (
              <SourceAccountMapping
                sources={sources}
                accounts={activeAccounts}
                targets={targets}
                onChange={(name, target) => {
                  rememberTarget(name, target);
                  setChosenTargets((prev) => ({ ...prev, [name]: target }));
                }}
              />
            )}

            {history.status === "loading" && <p className="text-xs text-ink-muted">{t("history_loading")}</p>}
            {history.status === "error" && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300"
              >
                <span>{t("history_error")}</span>
                <Button variant="secondary" onClick={history.retry}>
                  {t("history_retry")}
                </Button>
              </div>
            )}
            {skippedManualCount > 0 && history.status === "ready" && (
              <div
                role="alert"
                data-testid="csv-manual-skipped"
                className="flex items-start gap-2 rounded-lg border border-amber-500/60 bg-amber-500/15 p-3 text-sm font-semibold text-amber-300"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{t("manual_skipped", { count: skippedManualCount })}</span>
              </div>
            )}

            {/* Preview Counts & Totals */}
            {parsed && (
              <>
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="rounded-lg border border-line bg-surface-2/40 p-2.5">
                    <div className="text-xs text-ink-muted">{t("stat_ready")}</div>
                    <div className="mt-0.5 text-base font-bold text-emerald-400" data-testid="csv-stat-ready">
                      {readyCount}
                    </div>
                  </div>
                  <div className="rounded-lg border border-line bg-surface-2/40 p-2.5">
                    <div className="text-xs text-ink-muted">{t("stat_duplicates")}</div>
                    <div className="mt-0.5 text-base font-bold text-amber-400" data-testid="csv-stat-duplicates">
                      {duplicateCount}
                    </div>
                  </div>
                  <div className="rounded-lg border border-line bg-surface-2/40 p-2.5">
                    <div className="text-xs text-ink-muted">{t("stat_invalid")}</div>
                    <div className="mt-0.5 text-base font-bold text-ink-muted" data-testid="csv-stat-invalid">
                      {parsed.skippedRows}
                    </div>
                  </div>
                </div>

                {parsed.trades.length > 0 ? (
                  <>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 rounded-lg border border-line bg-surface-2/30 p-3 text-xs">
                      <div>
                        <span className="text-ink-muted block">{t("summary_gross")}</span>
                        <span className="font-mono font-semibold text-ink">
                          {fmt.money(parsed.totals.grossPnl, { sign: "always" })}
                        </span>
                      </div>
                      <div>
                        <span className="text-ink-muted block">{t("summary_fee")}</span>
                        <span className="font-mono font-semibold text-amber-400">
                          {fmt.money(parsed.totals.fee)}
                        </span>
                      </div>
                      <div>
                        <span className="text-ink-muted block">{t("summary_funding")}</span>
                        <span className="font-mono font-semibold text-ink">
                          {fmt.money(parsed.totals.funding, { sign: "always" })}
                        </span>
                      </div>
                      <div>
                        <span className="text-ink-muted block">{t("summary_net")}</span>
                        <span
                          className={`font-mono font-semibold ${
                            parsed.totals.netPnl >= 0 ? "text-emerald-400" : "text-rose-400"
                          }`}
                        >
                          {fmt.money(parsed.totals.netPnl, { sign: "always" })}
                        </span>
                      </div>
                    </div>

                    <ImportPreviewTable
                      rows={rows}
                      restored={restored}
                      showAccount={multi}
                      onToggle={toggleRestored}
                    />
                  </>
                ) : (
                  <div className="rounded-lg border border-line bg-surface-2/40 p-4 text-center text-xs text-ink-muted">
                    {t("no_valid_trades")}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
