"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { getActiveAccounts, isAccountArchived, useAccountStore, Account, type PayoutProgram } from "@/store/useAccountStore";
import { usePayoutStore } from "@/store/usePayoutStore";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { fetchRiskTrades } from "@/hooks/useAccountsRisk";
import { Archive, ArchiveRestore, ChevronDown, PlusCircle, Save, ShieldAlert, ShieldCheck, Lock, Dice5, RotateCcw } from "lucide-react";
import { useTranslations, useLocale } from "next-intl";
import { calculateAccount1RRisk } from "@/lib/riskEngine";
import { computePortfolioCashflow, sumPayoutsByAccount } from "@/lib/propCashflow";
import {
  DEFAULT_DRAWDOWN_MODE,
  DEFAULT_TRAILING_LOCK_MODE,
  DEFAULT_TRAILING_LOCK_OFFSET,
  accountResetOverride,
  computePropRiskSnapshot,
  type DrawdownMode,
  type TrailingLockMode,
} from "@/lib/propRisk";
import { VEST_SPLITS } from "@/lib/payoutRules";
import { nextAccountName } from '@/lib/accountName';
import { canResetAccount } from "@/lib/bulenoxReset";
import BulenoxResetModal from "@/components/BulenoxResetModal";
import { buildBrokerMatch } from "@/lib/brokerMatch";
import { BULENOX_SCALING, FIRM_TEMPLATES, getFirmTemplate, type FirmTemplateId } from "@/lib/firmTemplates";
import { formatQuickAssetsInput, parseQuickAssetsInput } from "@/lib/quickAssets";
import { useFormat } from "@/lib/useFormat";
import { isValidTimeZone } from "@/lib/tradingDay";
import { Link } from "@/i18n/routing";
import { useEstimatedRiskCounts } from "@/hooks/useEstimatedRiskCounts";
import { toast } from "sonner";
import { HardStopError, dailyProfitTargetAmount } from "@/lib/hardStop";
import clsx from "clsx";
import { Button, Modal } from "@/components/ui";

type AccountStatus = "Challenge" | "Funded" | "Personal";

const RESET_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export default function AccountsPage() {
  const { accounts, addAccount, updateAccount, deleteAccount, activeAccountId, setActiveAccount } = useAccountStore();
  const { payouts, allPayoutsLoaded, isLoading: payoutsLoading, schemaUnavailable: payoutsSchemaUnavailable, fetchAllPayouts } = usePayoutStore();
  const [isAdding, setIsAdding] = useState(false);
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Account | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [pendingReset, setPendingReset] = useState<Account | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [togglingArchiveId, setTogglingArchiveId] = useState<string | null>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement>(null);
  const t = useTranslations("Accounts");
  const c = useTranslations("Common");
  const locale = useLocale();
  const tRisk = useTranslations("Risk");
  const tHardStop = useTranslations("HardStop");
  const fmt = useFormat();
  const estimatedCounts = useEstimatedRiskCounts(accounts.map((a) => a.id));
  const totalEstimated = Object.values(estimatedCounts).reduce((sum, n) => sum + n, 0);

  useEffect(() => {
    if (!allPayoutsLoaded && !payoutsLoading && !payoutsSchemaUnavailable) {
      void fetchAllPayouts();
    }
  }, [allPayoutsLoaded, payoutsLoading, payoutsSchemaUnavailable, fetchAllPayouts]);

  const cashflow = useMemo(() => computePortfolioCashflow(accounts, payouts), [accounts, payouts]);
  const payoutsByAccount = useMemo(() => sumPayoutsByAccount(accounts, payouts), [accounts, payouts]);
  const activeAccounts = useMemo(() => getActiveAccounts(accounts), [accounts]);
  const archivedAccounts = useMemo(() => accounts.filter((a) => isAccountArchived(a)), [accounts]);

  // Form State
  const [selectedTemplate, setSelectedTemplate] = useState<FirmTemplateId>("custom");
  const [name, setName] = useState("");
  const [platform, setPlatform] = useState("");
  const [initialBalance, setInitialBalance] = useState("50000");
  const [purchaseCost, setPurchaseCost] = useState("");
  const [status, setStatus] = useState<AccountStatus>("Challenge");
  
  // Rule State
  const [payoutProgram, setPayoutProgram] = useState<PayoutProgram | "">("");
  const [profitSplit, setProfitSplit] = useState("");
  const [profitTarget, setProfitTarget] = useState("1500");
  const [maxPositions, setMaxPositions] = useState("20");
  const [maxTradesPerDay, setMaxTradesPerDay] = useState("");
  const [quickAssetsInput, setQuickAssetsInput] = useState(() =>
    formatQuickAssetsInput(getFirmTemplate("custom")?.rules.quickAssets),
  );
  const [consistencyPercent, setConsistencyPercent] = useState("50");
  const [consistencyResetOnPayout, setConsistencyResetOnPayout] = useState(false);
  const [trailingMaxDrawdown, setTrailingMaxDrawdown] = useState("1000");
  const [drawdownMode, setDrawdownMode] = useState<DrawdownMode>(DEFAULT_DRAWDOWN_MODE);
  const [trailingLockMode, setTrailingLockMode] = useState<TrailingLockMode>(DEFAULT_TRAILING_LOCK_MODE);
  const [trailingLockOffset, setTrailingLockOffset] = useState(String(DEFAULT_TRAILING_LOCK_OFFSET));
  // Per-account trading-day reset override (P3 D7); blank = the user's timezone at 00:00.
  const [resetTime, setResetTime] = useState("");
  const [resetTz, setResetTz] = useState("");
  const [maxDailyLoss, setMaxDailyLoss] = useState("500");
  const [maxDailyLossType, setMaxDailyLossType] = useState<"%" | "$">("$");
  const [dailyProfitTarget, setDailyProfitTarget] = useState("");
  const [dailyProfitTargetType, setDailyProfitTargetType] = useState<"%" | "$">("$");
  const [defaultRiskType, setDefaultRiskType] = useState<"%" | "$">("%");
  const [defaultRiskValue, setDefaultRiskValue] = useState("5");
  const [riskBase, setRiskBase] = useState<"drawdown" | "balance">("drawdown");
  const [enableHardStop, setEnableHardStop] = useState(false);
  const [dailyLossAlertThreshold, setDailyLossAlertThreshold] = useState("80");

  // "Match broker": `at` moves only when one of the two fields was typed in.
  const [matchBalance, setMatchBalance] = useState("");
  const [matchThreshold, setMatchThreshold] = useState("");
  const [matchTouched, setMatchTouched] = useState({ balance: false, threshold: false });

  // Set by a template or the edited account; the tiers follow the balance on save.
  const [hasScaling, setHasScaling] = useState(false);
  const templateInfo = getFirmTemplate(selectedTemplate);

  const programOptions: PayoutProgram[] =
    status !== "Funded"
      ? []
      : /bulenox/i.test(platform)
        ? ["bulenox_master", "bulenox_momentum", "bulenox_fast_track"]
        : /\bvest\b/i.test(platform)
          ? ["vest_funded"]
          : [];

  const handleApplyTemplate = (templateId: FirmTemplateId) => {
    setSelectedTemplate(templateId);
    if (templateId === "custom") return;
    const tpl = getFirmTemplate(templateId);
    if (!tpl) return;
    if (!editingAccountId && name.trim() === "") {
      setName(nextAccountName(tpl.name, accounts.map((a) => a.name)));
    }
    setPlatform(tpl.platform);
    setStatus(tpl.status);
    setPayoutProgram(tpl.rules.payoutProgram ?? "");
    setProfitSplit(tpl.rules.profitSplit ? String(tpl.rules.profitSplit) : "");
    setInitialBalance(String(tpl.initialBalance));
    if (!editingAccountId || purchaseCost.trim() === "") {
      const fee = tpl.simulator?.evalFee ?? tpl.fee;
      setPurchaseCost(fee ? String(fee) : "");
    }
    setHasScaling(Boolean(tpl.rules.scaling));
    setProfitTarget(String(tpl.rules.profitTarget ?? 0));
    setMaxPositions(String(tpl.rules.maxPositions ?? 10));
    setMaxTradesPerDay(tpl.rules.maxTradesPerDay !== undefined ? String(tpl.rules.maxTradesPerDay) : "");
    setQuickAssetsInput(formatQuickAssetsInput(tpl.rules.quickAssets));
    setConsistencyPercent(String(tpl.rules.consistencyPercent ?? 0));
    setConsistencyResetOnPayout(Boolean(tpl.rules.consistencyResetOnPayout));
    setTrailingMaxDrawdown(String(tpl.rules.trailingMaxDrawdown));
    setDrawdownMode(tpl.rules.drawdownMode || DEFAULT_DRAWDOWN_MODE);
    setTrailingLockMode(tpl.rules.trailingLockMode || DEFAULT_TRAILING_LOCK_MODE);
    setTrailingLockOffset(String(tpl.rules.trailingLockOffset ?? DEFAULT_TRAILING_LOCK_OFFSET));
    setResetTime(tpl.rules.resetTime ?? "");
    setResetTz(tpl.rules.resetTz ?? "");
    setMaxDailyLoss(tpl.rules.maxDailyLoss !== undefined ? String(tpl.rules.maxDailyLoss) : "");
    setMaxDailyLossType(tpl.rules.maxDailyLossType || "$");
    setDailyProfitTarget(tpl.rules.dailyProfitTarget !== undefined ? String(tpl.rules.dailyProfitTarget) : "");
    setDailyProfitTargetType(tpl.rules.dailyProfitTargetType || "$");
    setDefaultRiskType(tpl.rules.defaultRiskType || "%");
    setDefaultRiskValue(String(tpl.rules.defaultRiskValue ?? 5));
    setRiskBase(tpl.rules.riskBase || "drawdown");
    setEnableHardStop(Boolean(tpl.rules.enableHardStop));
    setDailyLossAlertThreshold(String(tpl.rules.dailyLossAlertThreshold ?? 80));
  };

  const handleAddNew = () => {
    setSelectedTemplate("custom");
    setName("");
    setPlatform("");
    setInitialBalance("50000");
    setPurchaseCost("");
    setStatus("Challenge");
    setPayoutProgram("");
    setProfitSplit("");
    setProfitTarget("1500");
    setMaxPositions("20");
    setMaxTradesPerDay("");
    setQuickAssetsInput(formatQuickAssetsInput(getFirmTemplate("custom")?.rules.quickAssets));
    setConsistencyPercent("50");
    setConsistencyResetOnPayout(false);
    setTrailingMaxDrawdown("1000");
    setDrawdownMode(DEFAULT_DRAWDOWN_MODE);
    setTrailingLockMode(DEFAULT_TRAILING_LOCK_MODE);
    setTrailingLockOffset(String(DEFAULT_TRAILING_LOCK_OFFSET));
    setResetTime("");
    setResetTz("");
    setMaxDailyLoss("500");
    setMaxDailyLossType("$");
    setDailyProfitTarget("");
    setDailyProfitTargetType("$");
    setDefaultRiskType("%");
    setDefaultRiskValue("5");
    setRiskBase("drawdown");
    setEnableHardStop(false);
    setDailyLossAlertThreshold("80");
    setHasScaling(false);
    setMatchBalance("");
    setMatchThreshold("");
    setMatchTouched({ balance: false, threshold: false });
    setEditingAccountId(null);
    setIsAdding(true);
  };

  const closeDelete = () => {
    if (!isDeleting) setPendingDelete(null);
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setIsDeleting(true);
    cancelDeleteRef.current?.focus(); // the confirm button gets disabled; keep focus in the dialog
    try {
      await deleteAccount(pendingDelete.id);
    } catch {
      toast.error(c("failed_delete"));
    } finally {
      setIsDeleting(false);
      setPendingDelete(null);
    }
  };

  const handleToggleArchive = async (account: Account, archive: boolean) => {
    if (togglingArchiveId === account.id) return;
    setTogglingArchiveId(account.id);
    try {
      await updateAccount(account.id, {
        rules: {
          ...account.rules,
          archived: archive,
        },
      });
      if (archive && activeAccountId === account.id) {
        const nextActive = accounts.find((a) => a.id !== account.id && !isAccountArchived(a));
        if (nextActive) {
          setActiveAccount(nextActive.id);
        }
      }
      toast.success(
        archive
          ? t("archived_toast", { name: account.name })
          : t("restored_toast", { name: account.name }),
      );
    } catch (err) {
      if (err instanceof HardStopError && err.code === "HARD_STOP_CONFIG_LOCKED") {
        toast.error(tHardStop("configLocked"));
      } else {
        console.error(err);
        toast.error(c("failed_save"));
      }
    } finally {
      setTogglingArchiveId(null);
    }
  };

  const handleEdit = (account: Account) => {
    setName(account.name);
    const [plat, stat] = account.type.split(" - ");
    setPlatform(plat || "");
    setStatus((stat as AccountStatus) || "Challenge");
    setInitialBalance(account.initialBalance.toString());
    setPurchaseCost(account.purchaseCost && account.purchaseCost > 0 ? String(account.purchaseCost) : "");
    
    const rules = account.rules || ({} as Account["rules"]);
    setSelectedTemplate("custom");
    setPayoutProgram(rules.payoutProgram ?? "");
    setProfitSplit(rules.profitSplit ? String(rules.profitSplit) : "");
    setProfitTarget(rules.profitTarget !== undefined ? rules.profitTarget.toString() : "0");
    setMaxPositions(rules.maxPositions !== undefined ? rules.maxPositions.toString() : "0");
    setMaxTradesPerDay(rules.maxTradesPerDay !== undefined ? String(rules.maxTradesPerDay) : "");
    setQuickAssetsInput(formatQuickAssetsInput(rules.quickAssets));
    setConsistencyPercent(rules.consistencyPercent !== undefined ? rules.consistencyPercent.toString() : "0");
    setConsistencyResetOnPayout(Boolean(rules.consistencyResetOnPayout));
    setTrailingMaxDrawdown(rules.trailingMaxDrawdown?.toString() || "");
    setDrawdownMode(rules.drawdownMode || DEFAULT_DRAWDOWN_MODE);
    setTrailingLockMode(rules.trailingLockMode || DEFAULT_TRAILING_LOCK_MODE);
    setTrailingLockOffset(String(rules.trailingLockOffset ?? DEFAULT_TRAILING_LOCK_OFFSET));
    setResetTime(rules.resetTime ?? "");
    setResetTz(rules.resetTz ?? "");
    setMaxDailyLoss(rules.maxDailyLoss?.toString() || "");
    setMaxDailyLossType(rules.maxDailyLossType || "$");
    setDailyProfitTarget(rules.dailyProfitTarget ? String(rules.dailyProfitTarget) : "");
    setDailyProfitTargetType(rules.dailyProfitTargetType || "$");
    setDefaultRiskType(rules.defaultRiskType || "%");
    setDefaultRiskValue((rules.defaultRiskValue ?? 5).toString());
    setRiskBase(rules.riskBase || "drawdown");
    setEnableHardStop(rules.enableHardStop ?? false);
    setDailyLossAlertThreshold((rules.dailyLossAlertThreshold ?? 80).toString());
    
    setHasScaling(Boolean(rules.scaling));
    setMatchBalance(rules.brokerMatch?.balance?.toString() ?? "");
    setMatchThreshold(rules.brokerMatch?.threshold?.toString() ?? "");
    setMatchTouched({ balance: false, threshold: false });
    
    setEditingAccountId(account.id);
    setIsAdding(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedResetTime = resetTime.trim();
    const trimmedResetTz = resetTz.trim();
    if (trimmedResetTime !== "" && !RESET_TIME_PATTERN.test(trimmedResetTime)) {
      toast.error(t('resetOverride.invalidTime'));
      return;
    }
    if (trimmedResetTz !== "" && !isValidTimeZone(trimmedResetTz)) {
      toast.error(t('resetOverride.invalidTz'));
      return;
    }
    const trimmedMaxTrades = maxTradesPerDay.trim();
    let parsedMaxTrades: number | undefined = undefined;
    if (trimmedMaxTrades !== "") {
      const n = Number(trimmedMaxTrades);
      if (!Number.isInteger(n) || n <= 0) {
        toast.error(t("max_trades_per_day_invalid"));
        return;
      }
      parsedMaxTrades = n;
    }
    const trimmedPurchaseCost = purchaseCost.trim();
    let parsedPurchaseCost = 0;
    if (trimmedPurchaseCost !== "") {
      const parsed = Number(trimmedPurchaseCost);
      if (!Number.isFinite(parsed) || parsed < 0) {
        toast.error(t("purchase_cost_invalid"));
        return;
      }
      parsedPurchaseCost = Number(parsed.toFixed(2));
    }
    const parsedQuickAssets = parseQuickAssetsInput(quickAssetsInput);
    const editingAccount = editingAccountId ? accounts.find((a) => a.id === editingAccountId) : undefined;
    let brokerMatch = editingAccount?.rules?.brokerMatch;
    if (matchTouched.balance || matchTouched.threshold) {
      // A field left as prefilled is stale once `at` moves: carry today's computed number instead.
      // The same numbers tell whether a lone threshold is below the balance.
      const carries =
        (!matchTouched.balance && matchBalance !== "") || (!matchTouched.threshold && matchThreshold !== "");
      let current = null;
      if (editingAccount && (carries || matchBalance.trim() === "")) {
        try {
          if (!allPayoutsLoaded && !payoutsSchemaUnavailable) throw new Error("payouts not loaded");
          current = computePropRiskSnapshot(await fetchRiskTrades([editingAccount.id]), editingAccount, {
            tz: usePreferenceStore.getState().preferences?.timezone || "UTC",
            override: accountResetOverride(editingAccount),
            payouts,
          });
        } catch (err) {
          console.error(err);
          toast.error(c("failed_save"));
          return;
        }
      }
      const built = buildBrokerMatch({
        balance: { raw: matchBalance, touched: matchTouched.balance },
        threshold: { raw: drawdownMode === "Static" ? "" : matchThreshold, touched: matchTouched.threshold },
        current,
        fallbackBalance: Number(initialBalance),
        now: new Date(),
      });
      if (built.error) {
        toast.error(t(`brokerMatch.${built.error}`));
        return;
      }
      brokerMatch = built.match;
    }
    const trimmedDailyProfitTarget = dailyProfitTarget.trim();
    const parsedDailyProfitTarget =
      trimmedDailyProfitTarget !== "" &&
      Number.isFinite(Number(trimmedDailyProfitTarget)) &&
      Number(trimmedDailyProfitTarget) > 0
        ? Number(trimmedDailyProfitTarget)
        : undefined;
    const accountData = {
      name,
      type: `${platform} - ${status}`,
      initialBalance: Number(initialBalance),
      purchaseCost: parsedPurchaseCost,
      rules: {
        profitTarget: Number(profitTarget) || 0,
        maxPositions: Number(maxPositions) || 0,
        maxTradesPerDay: parsedMaxTrades,
        quickAssets: parsedQuickAssets.length > 0 ? parsedQuickAssets : undefined,
        consistencyPercent: Number(consistencyPercent) || 0,
        consistencyResetOnPayout,
        trailingMaxDrawdown: Number(trailingMaxDrawdown),
        drawdownMode,
        trailingLockMode: drawdownMode === "Static" ? "none" : trailingLockMode,
        trailingLockOffset:
          drawdownMode !== "Static" && trailingLockMode === "starting_balance_plus"
            ? Number(trailingLockOffset) || DEFAULT_TRAILING_LOCK_OFFSET
            : undefined,
        resetTime: trimmedResetTime !== "" ? trimmedResetTime : undefined,
        resetTz: trimmedResetTz !== "" ? trimmedResetTz : undefined,
        maxDailyLoss: maxDailyLoss.trim() !== "" ? Number(maxDailyLoss) : undefined,
        maxDailyLossType,
        dailyProfitTarget: parsedDailyProfitTarget,
        dailyProfitTargetType: parsedDailyProfitTarget !== undefined ? dailyProfitTargetType : undefined,
        defaultRiskType,
        defaultRiskValue: defaultRiskValue ? Number(defaultRiskValue) : 5,
        riskBase,
        enableHardStop,
        dailyLossAlertThreshold: Number(dailyLossAlertThreshold) || 80,
        ...(editingAccount?.rules?.archived ? { archived: true } : {}),
        ...(brokerMatch ? { brokerMatch } : {}),
        ...(programOptions.includes(payoutProgram as PayoutProgram)
          ? {
              payoutProgram: payoutProgram as PayoutProgram,
              ...(payoutProgram === "vest_funded" && profitSplit ? { profitSplit: Number(profitSplit) } : {}),
            }
          : {}),
        ...(hasScaling && BULENOX_SCALING[Number(initialBalance)]
          ? { scaling: [...BULENOX_SCALING[Number(initialBalance)]] }
          : {}),
      },
    };

    if (editingAccountId) {
      try {
        await updateAccount(editingAccountId, accountData);
      } catch (err) {
        // D6: loosening Hard Stop on a locked day is refused; keep the form open with the reason.
        if (err instanceof HardStopError && err.code === "HARD_STOP_CONFIG_LOCKED") {
          toast.error(tHardStop("configLocked"));
        } else {
          console.error(err);
          toast.error(c("failed_save"));
        }
        return;
      }
    } else {
      try {
        await addAccount(accountData);
      } catch (err) {
        console.error(err);
        toast.error(c("failed_save"));
        return;
      }
    }
    setIsAdding(false);
    setEditingAccountId(null);
  };

  const renderAccountCard = (account: Account, archived: boolean) => {
    const isToggling = togglingArchiveId === account.id;
    return (
      <div
        key={account.id}
        data-testid={`account-card-${account.id}`}
        className={clsx(
          "rounded-xl border p-6 flex flex-col",
          archived
            ? "bg-gray-900/60 border-gray-800/80 opacity-85"
            : activeAccountId === account.id
              ? "bg-gray-900 border-green-500 ring-1 ring-green-500"
              : "bg-gray-900 border-gray-800",
        )}
      >
        <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 mb-4">
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 min-w-0">
            <h3 className="text-lg font-medium text-white truncate" title={account.name}>{account.name}</h3>
            {archived && (
              <span className="shrink-0 inline-flex items-center rounded-md bg-gray-800 border border-white/10 px-1.5 py-0.5 text-xs font-medium text-gray-300">
                {t("archived_badge")}
              </span>
            )}
            {(estimatedCounts[account.id] ?? 0) > 0 && (
              <span
                title={tRisk("estimatedHint")}
                className="shrink-0 inline-flex items-center rounded-md bg-amber-500/10 border border-amber-500/30 px-1.5 py-0.5 text-[10px] font-bold text-amber-300"
              >
                {tRisk("estimatedCount", { count: estimatedCounts[account.id] })}
              </span>
            )}
          </div>
          <span className={clsx(
            "shrink-0 inline-flex items-center rounded-md px-2 py-1 text-xs font-medium ring-1 ring-inset",
            account.type.includes('Personal')
              ? 'bg-purple-500/10 text-purple-400 ring-purple-500/20'
              : account.type.includes('Challenge')
              ? 'bg-blue-500/10 text-blue-400 ring-blue-500/20'
              : 'bg-green-500/10 text-green-400 ring-green-500/20'
          )}>
            {account.type}
          </span>
        </div>
        <dl className="grid grid-cols-1 gap-x-4 gap-y-4 sm:grid-cols-2 flex-1">
          <div className="sm:col-span-1">
            <dt className="text-sm font-medium text-gray-400">{t('balance')}</dt>
            <dd className="mt-1 text-sm text-white">{fmt.money(account.initialBalance, { decimals: 0 })}</dd>
          </div>
          <div className="sm:col-span-1">
            <dt className="text-sm font-medium text-gray-400">{t('drawdown')}</dt>
            <dd className="mt-1 text-sm text-white">
              {fmt.money(account.rules.trailingMaxDrawdown, { decimals: 0 })} (
              {account.rules.drawdownMode === 'Static'
                ? t('static_dd')
                : account.rules.drawdownMode === 'End of Day'
                  ? t('end_of_day')
                  : t('intraday')}
              )
              {account.rules.drawdownMode !== 'Static' && account.rules.trailingLockMode === 'starting_balance' && (
                <span className="ml-1.5 inline-flex items-center rounded-md bg-emerald-500/10 border border-emerald-500/30 px-1.5 py-0.5 text-xs font-medium text-emerald-300">
                  {t('lock_badge_starting')}
                </span>
              )}
              {account.rules.drawdownMode !== 'Static' && account.rules.trailingLockMode === 'starting_balance_plus' && (
                <span className="ml-1.5 inline-flex items-center rounded-md bg-emerald-500/10 border border-emerald-500/30 px-1.5 py-0.5 text-xs font-medium text-emerald-300">
                  {t('lock_badge_plus', { offset: fmt.money(account.rules.trailingLockOffset ?? DEFAULT_TRAILING_LOCK_OFFSET, { decimals: 0 }) })}
                </span>
              )}
            </dd>
          </div>
          <div className="sm:col-span-1">
            <dt className="text-sm font-medium text-gray-400">{t('consistency')}</dt>
            <dd className="mt-1 text-sm text-white">{account.rules.consistencyPercent}%</dd>
          </div>
          {account.rules.maxTradesPerDay != null && account.rules.maxTradesPerDay > 0 && (
            <div className="sm:col-span-1">
              <dt className="text-sm font-medium text-gray-400">{t('max_trades_per_day_label')}</dt>
              <dd className="mt-1 text-sm text-amber-300 font-medium">
                {t('card_max_trades_day', { count: account.rules.maxTradesPerDay })}
              </dd>
            </div>
          )}
          {dailyProfitTargetAmount(account.rules, account.initialBalance) !== null && (
            <div className="sm:col-span-1">
              <dt className="text-sm font-medium text-gray-400">{t('card_daily_target')}</dt>
              <dd className="mt-1 text-sm text-emerald-300 font-medium">
                {fmt.money(dailyProfitTargetAmount(account.rules, account.initialBalance), { decimals: 0 })}
              </dd>
            </div>
          )}
          <div className="sm:col-span-2">
            <dt className="text-sm font-medium text-gray-400">{t('card_1r_bullets')}</dt>
            <dd className="mt-1 flex flex-wrap items-center justify-between gap-1 text-sm">
              {(() => {
                const rInfo = calculateAccount1RRisk(account, locale);
                return (
                  <>
                    <div className="flex items-center gap-1.5">
                      <span className="text-emerald-400 font-bold font-mono text-base">
                        {fmt.money(rInfo.riskDollar, { decimals: 0 })}
                      </span>
                      <span className="text-[11px] text-gray-400">
                        ({rInfo.riskBase === 'drawdown' ? `${account.rules.defaultRiskValue ?? 5}% DD` : rInfo.riskBase === 'balance' ? `${account.rules.defaultRiskValue ?? 1}% Balance` : t('risk_fixed_short')})
                      </span>
                    </div>
                    <span className={clsx(
                      "text-[10px] font-bold px-2 py-0.5 rounded-full border",
                      rInfo.safetyLevel === 'safe' ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300" :
                      rInfo.safetyLevel === 'moderate' ? "bg-amber-500/10 border-amber-500/30 text-amber-300" :
                      "bg-rose-500/10 border-rose-500/30 text-rose-300"
                    )}>
                      🛡️ {rInfo.bullets} Bullets
                    </span>
                  </>
                );
              })()}
            </dd>
          </div>
          {((account.purchaseCost ?? 0) > 0 || (payoutsByAccount[account.id] ?? 0) > 0) && (
            <div className="sm:col-span-2" data-testid="account-card-cashflow">
              <dt className="text-sm font-medium text-gray-400">{t("card_cashflow_label")}</dt>
              <dd className="mt-1 flex items-center gap-2 text-xs font-mono">
                <span className="text-rose-400 font-semibold">
                  {fmt.money(-(account.purchaseCost ?? 0), { decimals: 0, sign: "always" })}
                </span>
                <span className="text-gray-500">/</span>
                <span className="text-emerald-400 font-semibold">
                  {fmt.money(payoutsByAccount[account.id] ?? 0, { decimals: 0, sign: "always" })}
                </span>
              </dd>
            </div>
          )}
          <div className="sm:col-span-2">
            <dt className="text-sm font-medium text-gray-400">{t('platform_label')}</dt>
            <dd className="mt-1 flex items-center justify-between text-sm text-white">
              <span className="min-w-0 break-words">{account.type.split(' - ')[0]}</span>
              {account.rules.enableHardStop && (
                <span className="inline-flex items-center gap-1 rounded-md bg-rose-500/15 border border-rose-500/30 px-2 py-0.5 text-xs font-semibold text-rose-300">
                  <Lock className="w-3 h-3" /> {t('hard_stop_active')}
                </span>
              )}
            </dd>
          </div>
        </dl>
        <div className="mt-6 flex flex-wrap gap-2">
          {archived ? (
            <button
              type="button"
              disabled={isToggling}
              data-testid={`restore-account-${account.id}`}
              onClick={() => void handleToggleArchive(account, false)}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-md bg-emerald-500/15 px-3 py-2 text-sm font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
            >
              <ArchiveRestore className="h-4 w-4 shrink-0" aria-hidden="true" />
              {t("restore")}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setActiveAccount(account.id)}
                className={`flex-1 rounded-md px-3 py-2 text-sm font-semibold shadow-sm ${activeAccountId === account.id ? 'bg-green-600 text-white hover:bg-green-500' : 'bg-white/10 text-white hover:bg-white/20'}`}
              >
                {activeAccountId === account.id ? t('active') : t('set_active')}
              </button>
              <button
                type="button"
                disabled={isToggling}
                data-testid={`archive-account-${account.id}`}
                onClick={() => void handleToggleArchive(account, true)}
                className="inline-flex items-center gap-1 rounded-md bg-amber-500/10 px-3 py-2 text-sm font-semibold text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
              >
                <Archive className="h-4 w-4 shrink-0" aria-hidden="true" />
                {t("archive")}
              </button>
              {canResetAccount(account) && (
                <button
                  type="button"
                  data-testid={`reset-account-${account.id}`}
                  onClick={() => setPendingReset(account)}
                  className="inline-flex items-center gap-1 rounded-md bg-white/10 px-3 py-2 text-sm font-semibold text-white hover:bg-white/20"
                >
                  <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {t("reset.button")}
                </button>
              )}
            </>
          )}
          <button
            type="button"
            onClick={() => handleEdit(account)}
            className="rounded-md bg-blue-500/10 px-3 py-2 text-sm font-semibold text-blue-400 hover:bg-blue-500/20"
          >
            {t('edit')}
          </button>
          <button
            type="button"
            onClick={() => setPendingDelete(account)}
            className="rounded-md bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-400 hover:bg-red-500/20"
          >
            {c('delete')}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-2xl font-bold leading-7 text-white sm:truncate sm:text-3xl sm:tracking-tight">
            {t('accounts')}
          </h2>
          <p className="mt-1 text-sm text-gray-400">
            {t('manage_prop_firm')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/analytics?tab=simulator"
            className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-gray-200 hover:bg-white/10 hover:text-white transition-colors"
          >
            <Dice5 className="h-4 w-4 text-amber-400" aria-hidden="true" />
            <span>{t('cta_run_simulator')}</span>
          </Link>
          {!isAdding && (
            <button
              onClick={handleAddNew}
              className="inline-flex items-center rounded-md bg-green-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-green-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-green-600"
            >
              <PlusCircle className="-ml-0.5 mr-1.5 h-5 w-5" aria-hidden="true" />
              {t('new_account')}
            </button>
          )}
        </div>
      </div>

      {/* Real Prop-Firm Cashflow Summary Strip */}
      <section
        data-testid="prop-cashflow-strip"
        className="rounded-lg border border-white/10 bg-gray-900/50 p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-white">{t("cashflow_title")}</h3>
          {cashflow.roiPercent !== null && (
            <span
              className={clsx(
                "inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-mono font-semibold",
                cashflow.roiPercent >= 0
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                  : "bg-rose-500/10 border-rose-500/30 text-rose-300",
              )}
            >
              {t("cashflow_roi_badge", {
                percent: `${cashflow.roiPercent >= 0 ? "+" : ""}${Math.round(cashflow.roiPercent)}`,
              })}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-md border border-white/10 bg-white/5 p-3">
            <p className="text-xs text-gray-400">{t("cashflow_total_spent")}</p>
            <p
              className={clsx(
                "mt-1 text-lg font-bold font-mono",
                cashflow.totalSpent > 0 ? "text-rose-400" : "text-gray-200",
              )}
            >
              {fmt.money(cashflow.totalSpent)}
            </p>
          </div>
          <div className="rounded-md border border-white/10 bg-white/5 p-3">
            <p className="text-xs text-gray-400">{t("cashflow_total_payouts")}</p>
            <p
              className={clsx(
                "mt-1 text-lg font-bold font-mono",
                cashflow.totalPayouts > 0 ? "text-emerald-400" : "text-gray-200",
              )}
            >
              {fmt.money(cashflow.totalPayouts)}
            </p>
          </div>
          <div className="rounded-md border border-white/10 bg-white/5 p-3">
            <p className="text-xs text-gray-400">{t("cashflow_net")}</p>
            <p
              className={clsx(
                "mt-1 text-lg font-bold font-mono",
                cashflow.netCashflow > 0
                  ? "text-emerald-400"
                  : cashflow.netCashflow < 0
                    ? "text-rose-400"
                    : "text-gray-200",
              )}
            >
              {fmt.money(cashflow.netCashflow, { sign: "always" })}
            </p>
          </div>
        </div>

        {cashflow.totalSpent === 0 && (
          <p className="text-xs text-gray-400">{t("cashflow_empty_hint")}</p>
        )}
      </section>

      {isAdding && (
        <form onSubmit={handleSave} className="bg-gray-900 shadow-sm ring-1 ring-gray-800 sm:rounded-xl p-6">
          <h3 className="text-lg font-medium leading-6 text-white mb-4">{editingAccountId ? t('edit_account') : t('add_new_account')}</h3>
          <div className="mb-6 rounded-lg border border-white/10 bg-gray-950/60 p-4">
            <label htmlFor="firmTemplate" className="block text-sm font-medium leading-6 text-white">
              {t('template_label')}
            </label>
            <div className="mt-2">
              <select
                id="firmTemplate"
                name="firmTemplate"
                value={selectedTemplate}
                title={selectedTemplate === "custom" ? undefined : templateInfo?.name}
                onChange={(e) => handleApplyTemplate(e.target.value as FirmTemplateId)}
                className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3"
              >
                <option className="bg-gray-800" value="custom">{t('template_custom')}</option>
                {FIRM_TEMPLATES.filter((tpl) => tpl.id !== "custom").map((tpl) => (
                  <option key={tpl.id} className="bg-gray-800" value={tpl.id}>
                    {tpl.name}
                  </option>
                ))}
              </select>
            </div>
            <p className="mt-1.5 text-xs text-gray-400">{t('template_hint')}</p>
            {templateInfo?.note && (
              <p data-testid="template-note" className="mt-1 text-xs text-amber-300">
                {t(`template_note.${templateInfo.note}`)}{" "}
                <a href={templateInfo.sourceUrl} target="_blank" rel="noopener noreferrer" className="underline">
                  {t('template_note_link')}
                </a>
              </p>
            )}
          </div>
          <div className="grid grid-cols-1 gap-x-6 gap-y-8 sm:grid-cols-6">
            <div className="sm:col-span-2">
              <label htmlFor="name" className="block text-sm font-medium leading-6 text-white">{t('account_name_label')}</label>
              <div className="mt-2">
                <input type="text" name="name" id="name" required value={name} onChange={e => setName(e.target.value)} className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3" />
              </div>
            </div>
            
            <div className="sm:col-span-2">
              <label htmlFor="platform" className="block text-sm font-medium leading-6 text-white">{t('platform_label')}</label>
              <div className="mt-2">
                <input type="text" name="platform" id="platform" required value={platform} onChange={e => setPlatform(e.target.value)} className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3" />
              </div>
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="balance" className="block text-sm font-medium leading-6 text-white">{t('initial_balance_label')}</label>
              <div className="mt-2">
                <input type="number" name="balance" id="balance" required value={initialBalance} onChange={e => setInitialBalance(e.target.value)} className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3" />
              </div>
            </div>
            
            <div className="sm:col-span-2">
              <label htmlFor="status" className="block text-sm font-medium leading-6 text-white">{t('status')}</label>
              <div className="mt-2">
                <select id="status" name="status" value={status} onChange={e => setStatus(e.target.value as AccountStatus)} className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3">
                  <option className="bg-gray-800" value="Challenge">{t('challenge')}</option>
                  <option className="bg-gray-800" value="Funded">{t('funded')}</option>
                  <option className="bg-gray-800" value="Personal">{t('personal')}</option>
                </select>
              </div>
            </div>

            {programOptions.length > 0 && (
              <div className="sm:col-span-2">
                <label htmlFor="payoutProgram" className="block text-sm font-medium leading-6 text-white">{t('payout_program_label')}</label>
                <div className="mt-2">
                  <select id="payoutProgram" title={payoutProgram ? t(`payout_program.${payoutProgram}`) : undefined} value={payoutProgram} onChange={e => setPayoutProgram(e.target.value as PayoutProgram | "")} className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3">
                    <option className="bg-gray-800" value="">{t('payout_program_none')}</option>
                    {programOptions.map((program) => (
                      <option key={program} className="bg-gray-800" value={program}>{t(`payout_program.${program}`)}</option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {programOptions.includes("vest_funded") && payoutProgram === "vest_funded" && (
              <div className="sm:col-span-2">
                <label htmlFor="profitSplit" className="block text-sm font-medium leading-6 text-white">{t('profit_split_label')}</label>
                <div className="mt-2">
                  <select id="profitSplit" value={profitSplit} onChange={e => setProfitSplit(e.target.value)} className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3">
                    <option className="bg-gray-800" value="">{t('payout_program_none')}</option>
                    {VEST_SPLITS.map((split) => (
                      <option key={split} className="bg-gray-800" value={split}>{split}%</option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            <div className="sm:col-span-2">
              <label htmlFor="purchaseCost" className="block text-sm font-medium leading-6 text-white">
                {t("purchase_cost_label")}
              </label>
              <div className="mt-2">
                <input
                  type="number"
                  min="0"
                  step="any"
                  name="purchaseCost"
                  id="purchaseCost"
                  value={purchaseCost}
                  onChange={(e) => setPurchaseCost(e.target.value)}
                  placeholder={t("purchase_cost_placeholder")}
                  className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3"
                />
              </div>
              <p className="mt-1 text-xs text-gray-500">{t("purchase_cost_hint")}</p>
            </div>
          </div>

          <div className="mt-8 border-t border-gray-800 pt-8">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <h3 className="text-lg font-medium leading-6 text-white">{t('rules_limits')}</h3>
              <Link
                href="/analytics?tab=simulator"
                className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/20 bg-amber-500/10 px-2.5 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/20 transition-colors"
              >
                <Dice5 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('cta_run_simulator')}</span>
              </Link>
            </div>
            <div className="grid grid-cols-1 gap-x-6 gap-y-8 sm:grid-cols-6">
              
              <div className="sm:col-span-2">
                <label htmlFor="profitTarget" className="block text-sm font-medium leading-6 text-white">{t('profit_target_label')}</label>
                <div className="mt-2">
                  <input type="number" name="profitTarget" id="profitTarget" required value={profitTarget} onChange={e => setProfitTarget(e.target.value)} className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3" />
                </div>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="maxPositions" className="block text-sm font-medium leading-6 text-white">{t('max_positions_label')}</label>
                <div className="mt-2">
                  <input type="number" name="maxPositions" id="maxPositions" required value={maxPositions} onChange={e => setMaxPositions(e.target.value)} className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3" />
                </div>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="maxTradesPerDay" className="block text-sm font-medium leading-6 text-white">{t('max_trades_per_day_label')}</label>
                <div className="mt-2">
                  <input
                    type="number"
                    min="1"
                    step="1"
                    name="maxTradesPerDay"
                    id="maxTradesPerDay"
                    value={maxTradesPerDay}
                    onChange={e => setMaxTradesPerDay(e.target.value)}
                    placeholder={t('max_trades_per_day_placeholder')}
                    className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3"
                  />
                </div>
                <p className="mt-1 text-xs text-gray-500">{t('max_trades_per_day_hint')}</p>
              </div>

              <div className="sm:col-span-6">
                <label htmlFor="quickAssets" className="block text-sm font-medium leading-6 text-white">{t('quick_assets_label')}</label>
                <div className="mt-2">
                  <input
                    type="text"
                    name="quickAssets"
                    id="quickAssets"
                    value={quickAssetsInput}
                    onChange={e => setQuickAssetsInput(e.target.value)}
                    placeholder={t('quick_assets_placeholder')}
                    className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white font-mono shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3"
                  />
                </div>
                <p className="mt-1 text-xs text-gray-500">{t('quick_assets_hint')}</p>
                {parseQuickAssetsInput(quickAssetsInput).length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {parseQuickAssetsInput(quickAssetsInput).map((sym) => (
                      <span
                        key={sym}
                        className="inline-flex items-center rounded-md bg-white/5 border border-white/10 px-2 py-0.5 text-xs font-mono text-gray-200"
                      >
                        {sym}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="consistency" className="block text-sm font-medium leading-6 text-white">{t('consistency_rule_label')}</label>
                <div className="mt-2">
                  <input type="number" name="consistency" id="consistency" required value={consistencyPercent} onChange={e => setConsistencyPercent(e.target.value)} className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3" />
                </div>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="trailingMaxDrawdown" className="block text-sm font-medium leading-6 text-white">{t('trailing_max_drawdown_label')}</label>
                <div className="mt-2">
                  <input type="number" name="trailingMaxDrawdown" id="trailingMaxDrawdown" required value={trailingMaxDrawdown} onChange={e => setTrailingMaxDrawdown(e.target.value)} className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3" />
                </div>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="drawdownMode" className="block text-sm font-medium leading-6 text-white">{t('drawdown_mode_label')}</label>
                <div className="mt-2">
                  <select id="drawdownMode" name="drawdownMode" value={drawdownMode} onChange={e => setDrawdownMode(e.target.value as DrawdownMode)} className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3">
                    <option className="bg-gray-800" value="Static">{t('static_dd')}</option>
                    <option className="bg-gray-800" value="End of Day">{t('end_of_day')}</option>
                    <option className="bg-gray-800" value="Intraday">{t('intraday')}</option>
                  </select>
                </div>
              </div>

              {drawdownMode !== "Static" && (
                <>
                  <div className={trailingLockMode === "starting_balance_plus" ? "sm:col-span-2" : "sm:col-span-3"}>
                    <label htmlFor="trailingLockMode" className="block text-sm font-medium leading-6 text-white">{t('trailing_lock_label')}</label>
                    <div className="mt-2">
                      <select
                        id="trailingLockMode"
                        name="trailingLockMode"
                        value={trailingLockMode}
                        onChange={(e) => setTrailingLockMode(e.target.value as TrailingLockMode)}
                        className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3"
                      >
                        <option className="bg-gray-800" value="none">{t('trailing_lock_none')}</option>
                        <option className="bg-gray-800" value="starting_balance">{t('trailing_lock_starting')}</option>
                        <option className="bg-gray-800" value="starting_balance_plus">{t('trailing_lock_starting_plus')}</option>
                      </select>
                    </div>
                    <p className="mt-1 text-xs text-gray-500">{t('trailing_lock_hint')}</p>
                  </div>

                  {trailingLockMode === "starting_balance_plus" && (
                    <div className="sm:col-span-2">
                      <label htmlFor="trailingLockOffset" className="block text-sm font-medium leading-6 text-white">{t('trailing_lock_offset_label')}</label>
                      <div className="mt-2">
                        <input
                          type="number"
                          min="0"
                          id="trailingLockOffset"
                          name="trailingLockOffset"
                          value={trailingLockOffset}
                          onChange={(e) => setTrailingLockOffset(e.target.value)}
                          className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3"
                        />
                      </div>
                    </div>
                  )}
                </>
              )}

              <div className="sm:col-span-6">
                <label className="inline-flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    id="consistencyResetOnPayout"
                    checked={consistencyResetOnPayout}
                    onChange={(e) => setConsistencyResetOnPayout(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-white/20 bg-white/5 text-green-500 focus:ring-green-500"
                  />
                  <span>
                    <span className="block text-sm font-medium text-white">{t('consistency_reset_payout_label')}</span>
                    <span className="block text-xs text-gray-500">{t('consistency_reset_payout_hint')}</span>
                  </span>
                </label>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="resetTime" className="block text-sm font-medium leading-6 text-white">{t('resetOverride.timeLabel')}</label>
                <div className="mt-2">
                  <input type="time" id="resetTime" name="resetTime" value={resetTime} onChange={e => setResetTime(e.target.value)} className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3" />
                </div>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="resetTz" className="block text-sm font-medium leading-6 text-white">{t('resetOverride.tzLabel')}</label>
                <div className="mt-2">
                  <input type="text" id="resetTz" name="resetTz" value={resetTz} onChange={e => setResetTz(e.target.value)} placeholder="America/New_York" className="block w-full rounded-md border-0 bg-white/5 py-1.5 text-white shadow-sm ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6 px-3" />
                </div>
                <p className="mt-1 text-xs text-gray-500">{t('resetOverride.hint')}</p>
              </div>

              <div className="sm:col-span-3">
                <label htmlFor="maxDailyLoss" className="block text-sm font-medium leading-6 text-white">{t('max_daily_loss_label')}</label>
                <div className="mt-2 flex rounded-md shadow-sm">
                  <select
                    value={maxDailyLossType}
                    onChange={(e) => setMaxDailyLossType(e.target.value as "%" | "$")}
                    className="inline-flex items-center rounded-l-md border-0 bg-white/5 py-1.5 pl-3 pr-8 text-white ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6"
                  >
                    <option className="bg-gray-800" value="$">{t('amount_usd')}</option>
                    <option className="bg-gray-800" value="%">{t('percent')}</option>
                  </select>
                  <input
                    type="number"
                    name="maxDailyLoss"
                    id="maxDailyLoss"
                    value={maxDailyLoss}
                    onChange={(e) => setMaxDailyLoss(e.target.value)}
                    className="block w-full min-w-0 flex-1 rounded-none rounded-r-md border-0 bg-white/5 py-1.5 px-3 text-white ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6"
                    placeholder="e.g. 500"
                  />
                </div>
              </div>

              <div className="sm:col-span-3">
                <label htmlFor="dailyProfitTarget" className="block text-sm font-medium leading-6 text-white">{t('daily_profit_target_label')}</label>
                <div className="mt-2 flex rounded-md shadow-sm">
                  <select
                    aria-label={t('daily_profit_target_label')}
                    value={dailyProfitTargetType}
                    onChange={(e) => setDailyProfitTargetType(e.target.value as "%" | "$")}
                    className="inline-flex items-center rounded-l-md border-0 bg-white/5 py-1.5 pl-3 pr-8 text-white ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6"
                  >
                    <option className="bg-gray-800" value="$">{t('amount_usd')}</option>
                    <option className="bg-gray-800" value="%">{t('percent')}</option>
                  </select>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    name="dailyProfitTarget"
                    id="dailyProfitTarget"
                    value={dailyProfitTarget}
                    onChange={(e) => setDailyProfitTarget(e.target.value)}
                    className="block w-full min-w-0 flex-1 rounded-none rounded-r-md border-0 bg-white/5 py-1.5 px-3 text-white ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500 sm:text-sm sm:leading-6"
                    placeholder={t('daily_profit_target_placeholder')}
                  />
                </div>
                <p className="mt-1 text-xs text-gray-500">{t('daily_profit_target_hint')}</p>
              </div>

              {/* Enhanced 1R Risk Base & Bullets Engine */}
              <div className="sm:col-span-6 bg-gray-950/60 p-4 rounded-xl border border-white/10 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="defaultRiskValue" className="block text-sm font-bold text-white flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-400" />
                    {t('risk_1r_target')}
                  </label>
                  <span className="text-[11px] text-gray-400">
                    {t('risk_1r_desc')}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-gray-400 mb-1">{t('risk_base_label')}</label>
                    <select
                      value={defaultRiskType === "$" ? "fixed" : riskBase}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === "fixed") {
                          setDefaultRiskType("$");
                          setDefaultRiskValue("100");
                        } else if (val === "drawdown") {
                          setDefaultRiskType("%");
                          setRiskBase("drawdown");
                          setDefaultRiskValue("5"); // 5% Drawdown
                        } else {
                          setDefaultRiskType("%");
                          setRiskBase("balance");
                          setDefaultRiskValue("1"); // 1% Balance
                        }
                      }}
                      className="block w-full rounded-lg border-0 bg-white/5 py-2 text-white ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-emerald-500 sm:text-sm px-3"
                    >
                      <option className="bg-gray-900 text-white" value="drawdown">{t('risk_base_dd')}</option>
                      <option className="bg-gray-900 text-white" value="balance">{t('risk_base_balance')}</option>
                      <option className="bg-gray-900 text-white" value="fixed">{t('risk_base_fixed')}</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-gray-400 mb-1">
                      {defaultRiskType === "$" ? t('risk_value_amount') : t('risk_value_ratio')}
                    </label>
                    <input
                      type="number"
                      step="any"
                      required
                      name="defaultRiskValue"
                      id="defaultRiskValue"
                      value={defaultRiskValue}
                      onChange={(e) => setDefaultRiskValue(e.target.value)}
                      className="block w-full rounded-lg border-0 bg-white/5 py-2 px-3 text-white ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-emerald-500 sm:text-sm font-bold font-mono"
                      placeholder={defaultRiskType === "$" ? "e.g. 100" : "e.g. 5"}
                    />
                  </div>
                </div>

                {/* Live Preview Card */}
                {(() => {
                  const previewDetails = calculateAccount1RRisk({
                    id: "preview",
                    name: name || t('label_default_account'),
                    type: `${platform || "Prop"} - ${status}`,
                    initialBalance: Number(initialBalance) || 50000,
                    rules: {
                      trailingMaxDrawdown: Number(trailingMaxDrawdown) || 2000,
                      defaultRiskType,
                      defaultRiskValue: Number(defaultRiskValue) || 1,
                      riskBase,
                    }
                  }, locale);

                  return (
                    <div className={clsx(
                      "mt-2 p-3 rounded-xl border backdrop-blur-md transition-all",
                      previewDetails.safetyLevel === 'safe' ? "bg-emerald-500/5 border-emerald-500/20" :
                      previewDetails.safetyLevel === 'moderate' ? "bg-amber-500/5 border-amber-500/20" :
                      "bg-rose-500/10 border-rose-500/30"
                    )}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-gray-400">{t('preview_actual_1r')}</span>
                          <span className="text-lg font-bold font-mono text-emerald-400">
                            {fmt.money(previewDetails.riskDollar, { decimals: 0, respectPrivacy: false })}
                          </span>
                          <span className="text-xs text-gray-400">{t('per_trade')}</span>
                        </div>
                        <span className={clsx(
                          "text-xs font-bold px-2.5 py-1 rounded-full border flex items-center gap-1",
                          previewDetails.safetyLevel === 'safe' ? "bg-emerald-500/20 border-emerald-500/40 text-emerald-300" :
                          previewDetails.safetyLevel === 'moderate' ? "bg-amber-500/20 border-amber-500/40 text-amber-300" :
                          "bg-rose-500/20 border-rose-500/40 text-rose-300 animate-pulse"
                        )}>
                          🛡️ {previewDetails.bullets} Bullets ({previewDetails.safetyLevel === 'safe' ? t('safety_safe') : previewDetails.safetyLevel === 'moderate' ? t('safety_moderate') : t('safety_danger')})
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-gray-400">
                        {t('bullets_explanation', { riskBaseLabel: previewDetails.riskBaseLabel, bullets: previewDetails.bullets, maxDD: fmt.money(Number(trailingMaxDrawdown) || 2000, { decimals: 0, respectPrivacy: false }) })}
                      </p>
                      {previewDetails.safetyLevel === 'danger' && (
                        <div className="mt-2 flex items-center gap-1.5 text-xs text-rose-400 font-semibold bg-rose-500/10 p-2 rounded-lg border border-rose-500/20">
                          <ShieldAlert className="w-4 h-4 shrink-0 text-rose-400" />
                          <span>{t('danger_bullets_warning', { bullets: previewDetails.bullets })}</span>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* Hard Stop & Alert Thresholds */}
              <div className="sm:col-span-6 rounded-2xl bg-gray-950/60 p-4 border border-white/5 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="space-y-0.5">
                    <label className="text-sm font-semibold text-white flex items-center gap-2">
                      <Lock className="w-4 h-4 text-amber-400" />
                      {t('hard_stop_title')}
                    </label>
                    <p className="text-xs text-gray-400">
                      {t('hard_stop_desc')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEnableHardStop(!enableHardStop)}
                    className={clsx(
                      "relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none",
                      enableHardStop ? "bg-red-500" : "bg-gray-700"
                    )}
                  >
                    <span
                      className={clsx(
                        "pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out",
                        enableHardStop ? "translate-x-5" : "translate-x-0"
                      )}
                    />
                  </button>
                </div>

                <div className="pt-2 border-t border-white/5 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-gray-400 mb-1">
                      {t('alert_threshold_label')}
                    </label>
                    <input
                      type="number"
                      min="50"
                      max="100"
                      value={dailyLossAlertThreshold}
                      onChange={(e) => setDailyLossAlertThreshold(e.target.value)}
                      placeholder="80"
                      className="block w-full rounded-lg border-0 bg-white/5 py-1.5 text-white ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-amber-500 sm:text-sm px-3"
                    />
                    <span className="text-[10px] text-gray-500 mt-0.5 block">
                      {t('alert_threshold_hint', { threshold: dailyLossAlertThreshold })}
                    </span>
                  </div>
                </div>
              </div>

            </div>
          </div>

          <fieldset className="mt-6 rounded-lg border border-white/10 bg-gray-950/60 p-4">
            <legend className="px-1 text-sm font-medium text-white">{t('brokerMatch.title')}</legend>
            <p className="text-xs text-gray-400">{t('brokerMatch.hint')}</p>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium text-gray-400">
                {t('brokerMatch.balance')}
                <input type="number" step="any" name="matchBalance" value={matchBalance} onChange={(e) => { setMatchBalance(e.target.value); setMatchTouched((v) => ({ ...v, balance: true })); }} className="mt-1 block w-full rounded-md border-0 bg-white/5 py-1.5 px-3 text-sm text-white ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500" />
              </label>
              {drawdownMode !== "Static" && (
                <label className="block text-xs font-medium text-gray-400">
                  {t('brokerMatch.threshold')}
                  <input type="number" step="any" name="matchThreshold" value={matchThreshold} onChange={(e) => { setMatchThreshold(e.target.value); setMatchTouched((v) => ({ ...v, threshold: true })); }} className="mt-1 block w-full rounded-md border-0 bg-white/5 py-1.5 px-3 text-sm text-white ring-1 ring-inset ring-white/10 focus:ring-2 focus:ring-inset focus:ring-green-500" />
                </label>
              )}
            </div>
          </fieldset>

          <div className="mt-6 flex items-center justify-end gap-x-6">
            <button type="button" onClick={() => { setIsAdding(false); setEditingAccountId(null); }} className="text-sm font-semibold leading-6 text-white">
              {c('cancel')}
            </button>
            <button type="submit" className="inline-flex justify-center rounded-md bg-green-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-green-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-green-600">
              <Save className="-ml-0.5 mr-1.5 h-5 w-5" aria-hidden="true" />
              {t('save_account')}
            </button>
          </div>
        </form>
      )}

      {totalEstimated > 0 && (
        <div className="flex flex-col gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-semibold text-amber-200">{tRisk("estimatedBannerTitle")}</p>
            <p className="text-xs text-amber-200/80">{tRisk("estimatedBannerBody", { count: totalEstimated })}</p>
          </div>
          <Link
            href={{ pathname: "/journal", query: { estimatedRisk: "1" } }}
            className="shrink-0 rounded-lg bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-100 hover:bg-amber-500/30"
          >
            {tRisk("viewEstimated")}
          </Link>
        </div>
      )}

      {/* Active Account List */}
      <div data-testid="active-accounts-grid" className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {activeAccounts.map((account) => renderAccountCard(account, false))}
        {accounts.length === 0 && !isAdding && (
          <div className="col-span-full border-2 border-dashed border-gray-700 rounded-xl p-12 text-center">
            <h3 className="mt-2 text-sm font-semibold text-white">{t('no_accounts')}</h3>
            <p className="mt-1 text-sm text-gray-400">{t('get_started_new_account')}</p>
            <div className="mt-6">
              <button onClick={handleAddNew} type="button" className="inline-flex items-center rounded-md bg-green-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-green-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-green-600">
                <PlusCircle className="-ml-0.5 mr-1.5 h-5 w-5" aria-hidden="true" />
                {t('new_account')}
              </button>
            </div>
          </div>
        )}
        {accounts.length > 0 && activeAccounts.length === 0 && !isAdding && (
          <div data-testid="all-accounts-archived-empty" className="col-span-full border-2 border-dashed border-gray-700 rounded-lg p-8 text-center">
            <h3 className="text-sm font-semibold text-white">{t("no_active_accounts")}</h3>
            <p className="mt-1 text-sm text-gray-400">{t("no_active_accounts_desc")}</p>
            <div className="mt-4">
              <button onClick={handleAddNew} type="button" className="inline-flex items-center rounded-md bg-green-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-green-500">
                <PlusCircle className="-ml-0.5 mr-1.5 h-5 w-5" aria-hidden="true" />
                {t('new_account')}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Collapsible Archived / Closed Accounts Section */}
      {archivedAccounts.length > 0 && (
        <section
          data-testid="archived-accounts-section"
          className="rounded-lg border border-white/10 bg-gray-900/40"
        >
          <button
            type="button"
            data-testid="archived-accounts-toggle"
            aria-expanded={showArchived}
            onClick={() => setShowArchived((prev) => !prev)}
            className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-white/5 transition-colors rounded-lg"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Archive className="h-4 w-4 text-gray-400 shrink-0" aria-hidden="true" />
              <span className="text-sm font-semibold text-gray-200">
                {t("archived_section_title", { count: archivedAccounts.length })}
              </span>
            </div>
            <ChevronDown
              className={clsx("h-4 w-4 text-gray-400 transition-transform shrink-0", showArchived && "rotate-180")}
              aria-hidden="true"
            />
          </button>
          {showArchived && (
            <div className="border-t border-white/10 p-4 space-y-4">
              <p className="text-xs text-gray-400">{t("archived_section_hint")}</p>
              <div
                data-testid="archived-accounts-grid"
                className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3"
              >
                {archivedAccounts.map((account) => renderAccountCard(account, true))}
              </div>
            </div>
          )}
        </section>
      )}

      {pendingReset && <BulenoxResetModal account={pendingReset} onClose={() => setPendingReset(null)} />}

      <Modal
        open={pendingDelete !== null}
        onClose={closeDelete}
        role="alertdialog"
        size="sm"
        className="break-words"
        hideClose={isDeleting}
        initialFocusRef={cancelDeleteRef}
        title={t("delete_confirm_title")}
        description={t("delete_confirm_body", { name: pendingDelete?.name ?? "" })}
        footer={
          <>
            <Button ref={cancelDeleteRef} onClick={closeDelete} aria-disabled={isDeleting}>
              {c("cancel")}
            </Button>
            <Button variant="danger" onClick={confirmDelete} loading={isDeleting}>
              {t("delete_confirm_action")}
            </Button>
          </>
        }
      />
    </div>
  );
}
