"use client";

import React, { useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Upload, FileSpreadsheet, AlertTriangle, CheckCircle2, Copy, X } from "lucide-react";
import { toast } from "sonner";
import { Modal, Button } from "@/components/ui";
import { useAccountStore } from "@/store/useAccountStore";
import { isHistoryReady, useTradeStore, type NewTradeInput } from "@/store/useTradeStore";
import { useFormOverlayRegistration } from "@/store/useFormOverlayStore";
import { useFormat } from "@/lib/useFormat";
import { resolveRisk, suggestedRiskInput } from "@/lib/risk";
import { accountResetOverride } from "@/lib/propRisk";
import { resolveZone } from "@/lib/tradingDay";
import { useTradingDay } from "@/hooks/useTradingDay";
import { defaultSourceTimeZone, ImportSourceOptions, saveSourceTimeZone } from "@/components/ImportSourceOptions";
import {
  CSV_ADAPTER_IDS,
  detectCsvAdapter,
  detectImportAccountMismatch,
  inferGenericMapping,
  parseCsv,
  parseCsvImport,
  type CsvAdapterId,
  type GenericColumnMapping,
} from "@/lib/csvImport";

export interface ImportTradesModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type PreviewRowStatus = "new" | "duplicate" | "locked";

interface AnnotatedPreviewRow {
  trade: NewTradeInput;
  status: PreviewRowStatus;
}

const PREVIEW_LIMIT = 8;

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
  const { trades, importTrades } = useTradeStore();
  const historyReady = useTradeStore((s) => isHistoryReady(s, activeAccountId));
  const userTz = useTradingDay().tz;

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

  const resetState = () => {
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
  const isBulenox = /\bbulenox\b/i.test(`${activeAccount?.name ?? ""} ${activeAccount?.type ?? ""}`);
  const existingExternalIds = useMemo(
    () =>
      trades.flatMap((tr) => (tr.accountId === activeAccount?.id && tr.externalId ? [tr.externalId.trim()] : [])),
    [trades, activeAccount],
  );

  const parsed = useMemo(() => {
    if (!rawText || !activeAccount) return null;
    return parseCsvImport(rawText, {
      accountId: activeAccount.id,
      adapter: selectedAdapter,
      fallbackRiskAmount: effectiveFallbackRisk,
      columnMapping,
      sourceTimeZone,
      applyBulenoxFees: isBulenox && bulenoxFees,
      existingExternalIds,
    });
  }, [
    rawText,
    activeAccount,
    selectedAdapter,
    effectiveFallbackRisk,
    columnMapping,
    sourceTimeZone,
    isBulenox,
    bulenoxFees,
    existingExternalIds,
  ]);

  const accountMismatch = useMemo(
    () => (parsed?.accountHint && activeAccount ? detectImportAccountMismatch(parsed.accountHint, activeAccount) : null),
    [parsed, activeAccount],
  );

  const preview = useMemo(() => {
    if (!parsed || !activeAccount) return null;

    const existingExternalIds = new Set<string>();
    for (const tr of trades) {
      if (tr.accountId !== activeAccount.id) continue;
      if (tr.externalId && tr.externalId.trim() !== "") {
        existingExternalIds.add(tr.externalId.trim());
      }
    }

    const seenInFile = new Set<string>();
    let readyCount = 0;
    let duplicateCount = 0;
    const rows: AnnotatedPreviewRow[] = [];

    for (const item of parsed.trades) {
      const ext = item.externalId?.trim() || null;
      if (ext && (existingExternalIds.has(ext) || seenInFile.has(ext))) {
        duplicateCount += 1;
        rows.push({ trade: item, status: "duplicate" });
        continue;
      }
      if (ext) seenInFile.add(ext);

      readyCount += 1;
      rows.push({ trade: item, status: "new" });
    }

    return { rows, readyCount, duplicateCount };
  }, [parsed, activeAccount, trades]);

  const handleImport = async () => {
    if (!activeAccount || !parsed || parsed.trades.length === 0) return;
    setIsImporting(true);
    try {
      const res = await importTrades(activeAccount.id, parsed.trades);
      if (res.errorCount > 0) {
        toast.warning(
          t("toast_partial_error", { inserted: res.insertedCount, errors: res.errorCount }),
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
  const readyCount = preview?.readyCount ?? 0;
  // Tradovate fill matching needs every stored trade of the account.
  const waitingForHistory = parsed?.adapter === "tradovate" && !historyReady;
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
      description={t("description", { account: activeAccount.name })}
      footer={
        <>
          <Button variant="secondary" onClick={handleClose} disabled={isImporting}>
            {t("btn_cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={handleImport}
            disabled={isImporting || !parsed || readyCount === 0 || waitingForHistory}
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
                isBulenox && parsed?.missingFeeColumn
                  ? {
                      enabled: bulenoxFees,
                      total: (preview?.rows ?? []).reduce(
                        (sum, row) => sum + (row.status === "new" ? (row.trade.fee ?? 0) : 0),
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
            {accountMismatch && (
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

            {/* Preview Counts & Totals */}
            {parsed && preview && (
              <>
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="rounded-lg border border-line bg-surface-2/40 p-2.5">
                    <div className="text-xs text-ink-muted">{t("stat_ready")}</div>
                    <div className="mt-0.5 text-base font-bold text-emerald-400" data-testid="csv-stat-ready">
                      {preview.readyCount}
                    </div>
                  </div>
                  <div className="rounded-lg border border-line bg-surface-2/40 p-2.5">
                    <div className="text-xs text-ink-muted">{t("stat_duplicates")}</div>
                    <div className="mt-0.5 text-base font-bold text-amber-400" data-testid="csv-stat-duplicates">
                      {preview.duplicateCount}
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

                    {/* Preview Table */}
                    <div className="space-y-1.5">
                      <p className="text-xs font-medium text-ink-muted">
                        {t("preview_title", {
                          shown: Math.min(PREVIEW_LIMIT, preview.rows.length),
                          total: preview.rows.length,
                        })}
                      </p>
                      <div className="overflow-x-auto rounded-lg border border-line">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-line bg-surface-2/60 text-ink-muted">
                            <tr>
                              <th className="px-2.5 py-2 font-medium">{t("th_date")}</th>
                              <th className="px-2.5 py-2 font-medium">{t("th_asset")}</th>
                              <th className="px-2.5 py-2 font-medium">{t("th_side")}</th>
                              <th className="px-2.5 py-2 font-medium text-right">{t("th_size")}</th>
                              <th className="px-2.5 py-2 font-medium text-right">{t("th_net_pnl")}</th>
                              <th className="px-2.5 py-2 font-medium text-right">{t("th_risk")}</th>
                              <th className="px-2.5 py-2 font-medium text-right">{t("th_status")}</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-line">
                            {preview.rows.slice(0, PREVIEW_LIMIT).map((row, idx) => (
                              <tr key={`${row.trade.externalId ?? idx}-${idx}`} className="bg-surface-1">
                                <td className="px-2.5 py-1.5 font-mono text-ink-muted whitespace-nowrap">
                                  {(row.trade.date ?? "").slice(0, 16).replace("T", " ")}
                                </td>
                                <td className="px-2.5 py-1.5 font-semibold text-ink">{row.trade.asset}</td>
                                <td className="px-2.5 py-1.5 text-ink-muted">{row.trade.side ?? "—"}</td>
                                <td className="px-2.5 py-1.5 font-mono text-right text-ink">
                                  {row.trade.lotSize}
                                </td>
                                <td
                                  className={`px-2.5 py-1.5 font-mono text-right font-semibold ${
                                    row.trade.pnl >= 0 ? "text-emerald-400" : "text-rose-400"
                                  }`}
                                >
                                  {fmt.money(row.trade.pnl, { sign: "always" })}
                                </td>
                                <td className="px-2.5 py-1.5 font-mono text-right text-ink-muted">
                                  {row.trade.riskAmount != null
                                    ? fmt.money(row.trade.riskAmount)
                                    : t("unrated_risk")}
                                </td>
                                <td className="px-2.5 py-1.5 text-right whitespace-nowrap">
                                  {row.status === "new" && (
                                    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-emerald-400">
                                      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                      {t("status_new")}
                                    </span>
                                  )}
                                  {row.status === "duplicate" && (
                                    <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-1.5 py-0.5 text-amber-400">
                                      <Copy className="h-3 w-3" aria-hidden="true" />
                                      {t("status_duplicate")}
                                    </span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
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
