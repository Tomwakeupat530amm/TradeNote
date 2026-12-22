"use client";

import React, { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle, ShieldAlert } from "lucide-react";
import { Modal, Button } from "@/components/ui";
import { useAccountStore } from "@/store/useAccountStore";
import { useTradeStore } from "@/store/useTradeStore";
import { usePayoutStore } from "@/store/usePayoutStore";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { useFormOverlayRegistration } from "@/store/useFormOverlayStore";
import { useFormat } from "@/lib/useFormat";
import { resolveRisk } from "@/lib/risk";
import { computePropRiskSnapshot, accountResetOverride } from "@/lib/propRisk";
import { fallbackTimeZone, isValidTimeZone } from "@/lib/tradingDay";
import {
  calculatePerpsPosition,
  calculateFuturesPosition,
  calculateForexPosition,
  suggestCalculatorMode,
  FUTURES_PRESETS,
  FOREX_PRESETS,
  type CalculatorMode,
  type PerpsMarketCategory,
} from "@/lib/positionCalculator";
import { contractLimit } from "@/lib/firmTemplates";

export interface PositionCalculatorModalProps {
  isOpen: boolean;
  onClose: () => void;
  onApplySize?: (payload: { size: number; riskDollar: number }) => void;
}

const LEVERAGE_SHORTCUTS = [1, 3, 5, 10, 20] as const;

function parseNum(raw: string): number {
  const n = Number(raw.trim().replace(",", "."));
  return Number.isFinite(n) ? n : 0;
}

export function PositionCalculatorModal({
  isOpen,
  onClose,
  onApplySize,
}: PositionCalculatorModalProps) {
  const t = useTranslations("PositionCalculator");
  const fmt = useFormat();
  useFormOverlayRegistration("position-calculator", isOpen);

  const { accounts, activeAccountId } = useAccountStore();
  const { trades } = useTradeStore();
  const { payouts } = usePayoutStore();
  const { preferences } = usePreferenceStore();

  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === activeAccountId) ?? accounts[0] ?? null,
    [accounts, activeAccountId],
  );

  const oneR = useMemo(
    () =>
      activeAccount
        ? resolveRisk({ tradeRisk: null, account: activeAccount, suggestFromAccount: true }).amount
        : null,
    [activeAccount],
  );

  const snapshot = useMemo(() => {
    if (!activeAccount) return null;
    const prefTz = preferences?.timezone ?? null;
    const tz = isValidTimeZone(prefTz) ? (prefTz as string) : fallbackTimeZone();
    return computePropRiskSnapshot(trades, activeAccount, {
      tz,
      override: accountResetOverride(activeAccount),
      payouts,
    });
  }, [activeAccount, trades, payouts, preferences?.timezone]);

  const bufferRemaining =
    snapshot && activeAccount && activeAccount.rules?.trailingMaxDrawdown > 0 ? snapshot.bufferRemaining : null;
  const scalingLimit =
    snapshot && activeAccount
      ? (contractLimit(activeAccount.rules?.scaling, snapshot.currentBalance - activeAccount.initialBalance)?.max ?? null)
      : null;

  const maxPositions = useMemo<number | null>(() => {
    const raw = activeAccount?.rules?.maxPositions;
    return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : null;
  }, [activeAccount]);

  const suggestedMode = useMemo(() => suggestCalculatorMode(activeAccount), [activeAccount]);

  const [mode, setMode] = useState<CalculatorMode>(suggestedMode);
  const [riskInput, setRiskInput] = useState<string>(() => (oneR != null ? String(oneR) : "100"));

  // Synchronize suggested mode & default 1R when modal opens or active account changes
  const syncKey = `${isOpen ? "1" : "0"}:${activeAccount?.id ?? "none"}`;
  const [lastSyncKey, setLastSyncKey] = useState(syncKey);
  if (syncKey !== lastSyncKey) {
    setLastSyncKey(syncKey);
    if (isOpen) {
      setMode(suggestedMode);
      setRiskInput(oneR != null ? String(oneR) : "100");
    }
  }

  // Perps inputs
  const [perpsCategory, setPerpsCategory] = useState<PerpsMarketCategory>("crypto");
  const [entryPriceInput, setEntryPriceInput] = useState("100000");
  const [stopLossInput, setStopLossInput] = useState("99000");
  const [leverageInput, setLeverageInput] = useState("5");

  // Futures inputs
  const [futuresPresetId, setFuturesPresetId] = useState<string>("MNQ");
  const [stopPointsInput, setStopPointsInput] = useState("20");
  const [dollarPerPointInput, setDollarPerPointInput] = useState("2");

  // Scaling tables count minis; one mini is ten micros. A custom $/point is treated as a mini.
  const isMicro = ["MNQ", "MES", "MGC", "MCL"].includes(futuresPresetId);
  const contractCap = scalingLimit !== null ? scalingLimit * (isMicro ? 10 : 1) : maxPositions;

  // Forex inputs
  const [forexPresetId, setForexPresetId] = useState<string>("EURUSD");
  const [stopPipsInput, setStopPipsInput] = useState("20");
  const [pipValueInput, setPipValueInput] = useState("10");

  const riskDollar = parseNum(riskInput);

  const perpsResult = useMemo(
    () =>
      calculatePerpsPosition({
        riskDollar,
        entryPrice: parseNum(entryPriceInput),
        stopLossPrice: parseNum(stopLossInput),
        leverage: parseNum(leverageInput),
        marketCategory: perpsCategory,
        bufferRemaining,
      }),
    [riskDollar, entryPriceInput, stopLossInput, leverageInput, perpsCategory, bufferRemaining],
  );

  const futuresResult = useMemo(
    () =>
      calculateFuturesPosition({
        riskDollar,
        stopPoints: parseNum(stopPointsInput),
        dollarPerPoint: parseNum(dollarPerPointInput),
        maxPositions: contractCap,
        bufferRemaining,
      }),
    [riskDollar, stopPointsInput, dollarPerPointInput, contractCap, bufferRemaining],
  );

  const forexResult = useMemo(
    () =>
      calculateForexPosition({
        riskDollar,
        stopPips: parseNum(stopPipsInput),
        pipValuePerLot: parseNum(pipValueInput),
        bufferRemaining,
      }),
    [riskDollar, stopPipsInput, pipValueInput, bufferRemaining],
  );

  const currentSize =
    mode === "perps"
      ? perpsResult.valid
        ? perpsResult.qty
        : 0
      : mode === "futures"
        ? futuresResult.valid
          ? futuresResult.contracts
          : 0
        : forexResult.valid
          ? forexResult.lots
          : 0;

  const currentActualRisk =
    mode === "perps"
      ? riskDollar
      : mode === "futures"
        ? futuresResult.actualRiskDollar
        : forexResult.actualRiskDollar;

  const handleSelectFuturesPreset = (id: string) => {
    setFuturesPresetId(id);
    const preset = FUTURES_PRESETS.find((p) => p.id === id);
    if (preset) setDollarPerPointInput(String(preset.dollarPerPoint));
  };

  const handleSelectForexPreset = (id: string) => {
    setForexPresetId(id);
    const preset = FOREX_PRESETS.find((p) => p.id === id);
    if (preset) setPipValueInput(String(preset.pipValuePerLot));
  };

  const categoryLabel =
    perpsCategory === "index_fx"
      ? t("cat_index_fx")
      : perpsCategory === "metals"
        ? t("cat_metals")
        : t("cat_crypto");

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      size="md"
      title={t("title")}
      description={t("description")}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("btn_close")}
          </Button>
          {onApplySize && (
            <Button
              variant="primary"
              disabled={currentSize <= 0}
              data-testid="calc-apply-size"
              onClick={() => {
                onApplySize({ size: currentSize, riskDollar: currentActualRisk > 0 ? currentActualRisk : riskDollar });
                onClose();
              }}
            >
              {t("btn_apply", { size: currentSize })}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        {/* Account Context Bar */}
        {activeAccount && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface-2/50 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-ink-muted">
                {t("account_context")}:{" "}
                <strong className="text-ink" data-testid="calc-account-name">
                  {activeAccount.name}
                </strong>
              </span>
              {bufferRemaining !== null && (
                <span className="text-ink-muted">
                  {t("buffer_label")}:{" "}
                  <strong className="font-mono text-emerald-400" data-testid="calc-buffer-remaining">
                    {fmt.money(bufferRemaining)}
                  </strong>
                </span>
              )}
              {mode === "futures" && contractCap !== null && (
                <span className="text-ink-muted">
                  {t("max_positions_label")}:{" "}
                  <strong className="font-mono text-ink">{contractCap}</strong>
                </span>
              )}
            </div>
            {oneR !== null && oneR > 0 && (
              <button
                type="button"
                data-testid="calc-use-1r"
                onClick={() => setRiskInput(String(oneR))}
                className="rounded-md border border-accent/40 bg-accent/10 px-2 py-1 font-medium text-accent hover:bg-accent/20 cursor-pointer"
              >
                {t("use_1r_btn", { amount: fmt.money(oneR, { respectPrivacy: false }) })}
              </button>
            )}
          </div>
        )}

        {/* Mode Tabs */}
        <div
          role="tablist"
          className="grid grid-cols-3 gap-1 rounded-lg border border-line bg-surface-2/60 p-1"
        >
          {(
            [
              { id: "perps", label: t("tab_perps") },
              { id: "futures", label: t("tab_futures") },
              { id: "forex", label: t("tab_forex") },
            ] as const
          ).map((tab) => {
            const active = mode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`calc-tab-${tab.id}`}
                onClick={() => setMode(tab.id)}
                className={`rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  active
                    ? "bg-accent text-white"
                    : "text-ink-muted hover:text-ink hover:bg-surface-1/60"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Shared Risk ($) Input */}
        <div className="space-y-1">
          <label htmlFor="calc-risk-input" className="block text-xs font-medium text-ink-muted">
            {t("risk_label")}
          </label>
          <input
            id="calc-risk-input"
            data-testid="calc-risk-input"
            type="number"
            min="0"
            step="any"
            value={riskInput}
            onChange={(e) => setRiskInput(e.target.value)}
            className="w-full rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-sm text-ink focus:outline-none focus:ring-2 focus:ring-accent"
          />
        </div>

        {/* Mode-specific Inputs & Outputs */}
        {mode === "perps" && (
          <div className="space-y-3" data-testid="calc-panel-perps">
            <div className="space-y-1">
              <label htmlFor="calc-perps-category" className="block text-xs font-medium text-ink-muted">
                {t("market_category_label")}
              </label>
              <select
                id="calc-perps-category"
                data-testid="calc-perps-category"
                value={perpsCategory}
                onChange={(e) => setPerpsCategory(e.target.value as PerpsMarketCategory)}
                className="w-full rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs text-ink focus:outline-none focus:ring-2 focus:ring-accent"
              >
                <option value="crypto">{t("cat_crypto")}</option>
                <option value="index_fx">{t("cat_index_fx")}</option>
                <option value="metals">{t("cat_metals")}</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="calc-entry-input" className="block text-xs font-medium text-ink-muted">
                  {t("entry_price_label")}
                </label>
                <input
                  id="calc-entry-input"
                  data-testid="calc-entry-input"
                  type="number"
                  min="0"
                  step="any"
                  value={entryPriceInput}
                  onChange={(e) => setEntryPriceInput(e.target.value)}
                  className="w-full rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-sm text-ink"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="calc-sl-input" className="block text-xs font-medium text-ink-muted">
                  {t("stop_loss_label")}
                </label>
                <input
                  id="calc-sl-input"
                  data-testid="calc-sl-input"
                  type="number"
                  min="0"
                  step="any"
                  value={stopLossInput}
                  onChange={(e) => setStopLossInput(e.target.value)}
                  className="w-full rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-sm text-ink"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor="calc-leverage-input" className="text-xs font-medium text-ink-muted">
                  {t("leverage_label")}
                </label>
                <div className="flex items-center gap-1">
                  {LEVERAGE_SHORTCUTS.map((lev) => (
                    <button
                      key={lev}
                      type="button"
                      onClick={() => setLeverageInput(String(lev))}
                      className={`rounded-md border px-2 py-0.5 font-mono text-xs cursor-pointer ${
                        parseNum(leverageInput) === lev
                          ? "border-accent bg-accent/15 text-accent"
                          : "border-line bg-surface-2 text-ink-muted hover:text-ink"
                      }`}
                    >
                      {lev}x
                    </button>
                  ))}
                </div>
              </div>
              <input
                id="calc-leverage-input"
                data-testid="calc-leverage-input"
                type="number"
                min="0.1"
                step="any"
                value={leverageInput}
                onChange={(e) => setLeverageInput(e.target.value)}
                className="w-full rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-sm text-ink"
              />
            </div>

            {perpsResult.weekendLeverageWarning && perpsResult.weekendLeverageCap !== null && (
              <div
                role="alert"
                data-testid="calc-weekend-warning"
                className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-300"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  {t("warn_weekend_leverage", {
                    category: categoryLabel,
                    cap: perpsResult.weekendLeverageCap,
                  })}
                </span>
              </div>
            )}

            {perpsResult.bufferDangerWarning && bufferRemaining !== null && (
              <div
                role="alert"
                data-testid="calc-buffer-warning"
                className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-300"
              >
                <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  {t("warn_buffer_danger", { buffer: fmt.money(bufferRemaining, { respectPrivacy: false }) })}
                </span>
              </div>
            )}

            {perpsResult.valid ? (
              <div className="grid grid-cols-2 gap-2.5 rounded-lg border border-line bg-surface-2/40 p-3">
                <div>
                  <span className="text-xs text-ink-muted block">{t("out_qty")}</span>
                  <span className="font-mono text-lg font-bold text-emerald-400" data-testid="calc-perps-qty">
                    {perpsResult.qty}
                  </span>
                  {perpsResult.side && (
                    <span
                      className={`ml-2 rounded-md px-1.5 py-0.5 text-xs font-semibold ${
                        perpsResult.side === "Long"
                          ? "bg-emerald-500/15 text-emerald-400"
                          : "bg-rose-500/15 text-rose-400"
                      }`}
                    >
                      {perpsResult.side === "Long" ? t("out_side_long") : t("out_side_short")}
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-xs text-ink-muted block">{t("out_stop_distance")}</span>
                  <span className="font-mono text-lg font-bold text-ink" data-testid="calc-perps-stop-pct">
                    {fmt.percentValue(perpsResult.stopDistancePct)}
                  </span>
                </div>
                <div>
                  <span className="text-xs text-ink-muted block">{t("out_notional")}</span>
                  <span className="font-mono text-sm font-semibold text-ink" data-testid="calc-perps-notional">
                    {fmt.money(perpsResult.notionalUsd, { respectPrivacy: false })}
                  </span>
                </div>
                <div>
                  <span className="text-xs text-ink-muted block">{t("out_margin")}</span>
                  <span className="font-mono text-sm font-semibold text-accent" data-testid="calc-perps-margin">
                    {fmt.money(perpsResult.marginRequiredUsd, { respectPrivacy: false })}
                  </span>
                </div>
              </div>
            ) : (
              <p className="rounded-lg border border-line bg-surface-2/40 p-3 text-center text-xs text-ink-muted">
                {t("invalid_inputs")}
              </p>
            )}
          </div>
        )}

        {mode === "futures" && (
          <div className="space-y-3" data-testid="calc-panel-futures">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-ink-muted">{t("preset_label")}</span>
              <div className="flex flex-wrap gap-1.5">
                {FUTURES_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    data-testid={`calc-futures-preset-${p.id}`}
                    onClick={() => handleSelectFuturesPreset(p.id)}
                    className={`rounded-md border px-2 py-1 font-mono text-xs cursor-pointer ${
                      futuresPresetId === p.id
                        ? "border-accent bg-accent/15 text-accent font-semibold"
                        : "border-line bg-surface-2 text-ink-muted hover:text-ink"
                    }`}
                  >
                    {p.symbol}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setFuturesPresetId("custom")}
                  className={`rounded-md border px-2 py-1 text-xs cursor-pointer ${
                    futuresPresetId === "custom"
                      ? "border-accent bg-accent/15 text-accent font-semibold"
                      : "border-line bg-surface-2 text-ink-muted hover:text-ink"
                  }`}
                >
                  {t("preset_custom")}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="calc-stop-points" className="block text-xs font-medium text-ink-muted">
                  {t("stop_points_label")}
                </label>
                <input
                  id="calc-stop-points"
                  data-testid="calc-stop-points"
                  type="number"
                  min="0"
                  step="any"
                  value={stopPointsInput}
                  onChange={(e) => setStopPointsInput(e.target.value)}
                  className="w-full rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-sm text-ink"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="calc-dollar-per-point" className="block text-xs font-medium text-ink-muted">
                  {t("dollar_per_point_label")}
                </label>
                <input
                  id="calc-dollar-per-point"
                  data-testid="calc-dollar-per-point"
                  type="number"
                  min="0"
                  step="any"
                  value={dollarPerPointInput}
                  onChange={(e) => {
                    setDollarPerPointInput(e.target.value);
                    setFuturesPresetId("custom");
                  }}
                  className="w-full rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-sm text-ink"
                />
              </div>
            </div>

            {futuresResult.tooSmallWarning && (
              <div
                role="alert"
                data-testid="calc-futures-too-small"
                className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-300"
              >
                <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  {t("warn_futures_too_small", {
                    perContract: fmt.money(futuresResult.riskPerContract, { respectPrivacy: false }),
                  })}
                </span>
              </div>
            )}

            {futuresResult.maxPositionsExceededWarning && contractCap !== null && (
              <div
                role="alert"
                data-testid="calc-max-positions-warning"
                className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-300"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  {t(scalingLimit !== null ? "warn_scaling_limit" : "warn_max_positions", {
                    contracts: futuresResult.contracts,
                    max: contractCap,
                  })}
                </span>
              </div>
            )}

            {futuresResult.bufferDangerWarning && bufferRemaining !== null && (
              <div
                role="alert"
                data-testid="calc-buffer-warning"
                className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-300"
              >
                <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  {t("warn_buffer_danger", { buffer: fmt.money(bufferRemaining, { respectPrivacy: false }) })}
                </span>
              </div>
            )}

            {futuresResult.valid ? (
              <div className="grid grid-cols-3 gap-2.5 rounded-lg border border-line bg-surface-2/40 p-3">
                <div>
                  <span className="text-xs text-ink-muted block">{t("out_contracts")}</span>
                  <span
                    className={`font-mono text-xl font-bold ${
                      futuresResult.tooSmallWarning ? "text-rose-400" : "text-emerald-400"
                    }`}
                    data-testid="calc-futures-contracts"
                  >
                    {futuresResult.contracts}
                  </span>
                </div>
                <div>
                  <span className="text-xs text-ink-muted block">{t("out_risk_per_contract")}</span>
                  <span className="font-mono text-sm font-semibold text-ink">
                    {fmt.money(futuresResult.riskPerContract, { respectPrivacy: false })}
                  </span>
                </div>
                <div>
                  <span className="text-xs text-ink-muted block">{t("out_actual_risk")}</span>
                  <span className="font-mono text-sm font-semibold text-accent" data-testid="calc-futures-actual-risk">
                    {fmt.money(futuresResult.actualRiskDollar, { respectPrivacy: false })}
                  </span>
                </div>
              </div>
            ) : (
              <p className="rounded-lg border border-line bg-surface-2/40 p-3 text-center text-xs text-ink-muted">
                {t("invalid_inputs")}
              </p>
            )}
          </div>
        )}

        {mode === "forex" && (
          <div className="space-y-3" data-testid="calc-panel-forex">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-ink-muted">{t("preset_label")}</span>
              <div className="flex flex-wrap gap-1.5">
                {FOREX_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    data-testid={`calc-forex-preset-${p.id}`}
                    onClick={() => handleSelectForexPreset(p.id)}
                    className={`rounded-md border px-2 py-1 font-mono text-xs cursor-pointer ${
                      forexPresetId === p.id
                        ? "border-accent bg-accent/15 text-accent font-semibold"
                        : "border-line bg-surface-2 text-ink-muted hover:text-ink"
                    }`}
                  >
                    {p.symbol}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setForexPresetId("custom")}
                  className={`rounded-md border px-2 py-1 text-xs cursor-pointer ${
                    forexPresetId === "custom"
                      ? "border-accent bg-accent/15 text-accent font-semibold"
                      : "border-line bg-surface-2 text-ink-muted hover:text-ink"
                  }`}
                >
                  {t("preset_custom")}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="calc-stop-pips" className="block text-xs font-medium text-ink-muted">
                  {t("stop_pips_label")}
                </label>
                <input
                  id="calc-stop-pips"
                  data-testid="calc-stop-pips"
                  type="number"
                  min="0"
                  step="any"
                  value={stopPipsInput}
                  onChange={(e) => setStopPipsInput(e.target.value)}
                  className="w-full rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-sm text-ink"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="calc-pip-value" className="block text-xs font-medium text-ink-muted">
                  {t("pip_value_label")}
                </label>
                <input
                  id="calc-pip-value"
                  data-testid="calc-pip-value"
                  type="number"
                  min="0"
                  step="any"
                  value={pipValueInput}
                  onChange={(e) => {
                    setPipValueInput(e.target.value);
                    setForexPresetId("custom");
                  }}
                  className="w-full rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-sm text-ink"
                />
              </div>
            </div>

            {forexResult.tooSmallWarning && (
              <div
                role="alert"
                data-testid="calc-forex-too-small"
                className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-300"
              >
                <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{t("warn_forex_too_small")}</span>
              </div>
            )}

            {forexResult.bufferDangerWarning && bufferRemaining !== null && (
              <div
                role="alert"
                data-testid="calc-buffer-warning"
                className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-300"
              >
                <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  {t("warn_buffer_danger", { buffer: fmt.money(bufferRemaining, { respectPrivacy: false }) })}
                </span>
              </div>
            )}

            {forexResult.valid ? (
              <div className="grid grid-cols-3 gap-2.5 rounded-lg border border-line bg-surface-2/40 p-3">
                <div>
                  <span className="text-xs text-ink-muted block">{t("out_lots")}</span>
                  <span
                    className={`font-mono text-xl font-bold ${
                      forexResult.tooSmallWarning ? "text-rose-400" : "text-emerald-400"
                    }`}
                    data-testid="calc-forex-lots"
                  >
                    {forexResult.lots.toFixed(2)}
                  </span>
                </div>
                <div>
                  <span className="text-xs text-ink-muted block">{t("out_risk_per_lot")}</span>
                  <span className="font-mono text-sm font-semibold text-ink">
                    {fmt.money(forexResult.riskPerLot, { respectPrivacy: false })}
                  </span>
                </div>
                <div>
                  <span className="text-xs text-ink-muted block">{t("out_actual_risk")}</span>
                  <span className="font-mono text-sm font-semibold text-accent" data-testid="calc-forex-actual-risk">
                    {fmt.money(forexResult.actualRiskDollar, { respectPrivacy: false })}
                  </span>
                </div>
              </div>
            ) : (
              <p className="rounded-lg border border-line bg-surface-2/40 p-3 text-center text-xs text-ink-muted">
                {t("invalid_inputs")}
              </p>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
