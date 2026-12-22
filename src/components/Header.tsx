/* eslint-disable @next/next/no-img-element */
"use client";

import { useState, useEffect, useCallback } from "react";
import { Sparkles, Menu, X, PlusCircle, Eye, EyeOff, Calculator } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { useAuthStore } from "@/store/useAuthStore";
import { usePreferenceStore } from "@/store/usePreferenceStore";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/routing";
import { Sidebar } from "./Sidebar";
import { QuickLogTradeModal } from "./QuickLogTradeModal";
import { PositionCalculatorModal } from "./PositionCalculatorModal";
import { useHardStop } from "@/hooks/useHardStop";
import { useHardStopToast } from "@/hooks/useHardStopToast";
import { useAccountStore } from "@/store/useAccountStore";
import { useFormOverlayStore } from "@/store/useFormOverlayStore";
import { shouldOpenQuickLog } from "@/lib/hotkeys";
import { useQuickLogDeepLink } from "@/hooks/useQuickLogDeepLink";

export function Header() {
  const t = useTranslations('Header');
  const hardStop = useHardStop();
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const { user } = useAuthStore();
  const userEmail = user?.email || "trader@example.com";
  const userInitial = userEmail.charAt(0).toUpperCase();

  const { preferences, prefsLoaded, fetchPreferences, updatePreferences } = usePreferenceStore();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isQuickLogOpen, setIsQuickLogOpen] = useState(false);
  const [isCalculatorOpen, setIsCalculatorOpen] = useState(false);
  // A state setter is stable, so the deep link effect does not re-run on render.
  const openQuickLog = useCallback(() => setIsQuickLogOpen(true), []);
  useQuickLogDeepLink("desktop", Boolean(user), openQuickLog);
  const privacyMode = Boolean(preferences?.privacyMode);

  const handleTogglePrivacy = () => {
    void updatePreferences({ privacyMode: !privacyMode }).catch(() => undefined);
  };

  useHardStopToast(activeAccountId, hardStop, prefsLoaded);

  // Global shortcut: N for Quick Log
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // N opens Quick Log only when no form/modal is open. Read the overlay store
      // at keydown time (deps [] => a closure value would be stale). Never toggles closed.
      if (shouldOpenQuickLog(e, useFormOverlayStore.getState().isAnyOpen)) {
        e.preventDefault();
        setIsQuickLogOpen(true);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    fetchPreferences();
  }, [fetchPreferences]);

  if (!user) {
    return null;
  }

  return (
    <>
      <header className="sticky top-0 z-40 flex h-20 shrink-0 items-center gap-x-4 bg-gray-950/80 backdrop-blur-xl px-4 sm:gap-x-6 sm:px-6 lg:px-8 border-b border-white/5">
        <div className="flex md:hidden items-center">
          <button
            type="button"
            className="-m-2.5 p-2.5 text-gray-400 hover:text-white"
            onClick={() => setIsMobileMenuOpen(true)}
          >
            <span className="sr-only">{t("aria_open_sidebar")}</span>
            <Menu className="h-6 w-6" aria-hidden="true" />
          </button>
        </div>
        <div className="flex flex-1 gap-x-4 self-stretch lg:gap-x-6">
          <div className="flex flex-1" />
        <div className="flex items-center gap-x-2.5 sm:gap-x-3 lg:gap-x-4">
          {/* Quick Log Trade CTA Button */}
          <motion.button
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            type="button"
            onClick={() => setIsQuickLogOpen(true)}
            title={t('tooltip_quick_log')}
            className="relative flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-emerald-300 hover:text-white bg-emerald-500/15 hover:bg-emerald-500/25 rounded-xl transition-all border border-emerald-500/30 shadow-sm shadow-emerald-500/10 cursor-pointer"
          >
            <PlusCircle className="h-4 w-4 text-emerald-400" />
            <span className="hidden sm:inline">{t('quick_log_btn')}</span>
            <kbd className="hidden lg:inline-block px-1.5 py-0.5 text-[10px] font-mono bg-emerald-950/60 border border-emerald-500/40 rounded text-emerald-300">N</kbd>
          </motion.button>

          {/* Position Size Calculator */}
          <button
            type="button"
            onClick={() => setIsCalculatorOpen(true)}
            aria-label={t("calculator_btn")}
            title={t("tooltip_calculator")}
            data-testid="header-calculator-toggle"
            className="p-2 rounded-lg border bg-white/5 border-white/10 text-gray-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <Calculator className="h-4 w-4" aria-hidden="true" />
          </button>

          {/* Privacy Mode Toggle */}
          <button
            type="button"
            onClick={handleTogglePrivacy}
            aria-label={privacyMode ? t("privacy_disable") : t("privacy_enable")}
            aria-pressed={privacyMode}
            title={privacyMode ? t("privacy_disable") : t("privacy_enable")}
            data-testid="privacy-mode-toggle"
            className={`p-2 rounded-lg border transition-colors cursor-pointer ${
              privacyMode
                ? "bg-amber-500/15 border-amber-500/40 text-amber-300 hover:bg-amber-500/25"
                : "bg-white/5 border-white/10 text-gray-400 hover:text-white hover:bg-white/10"
            }`}
          >
            {privacyMode ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
          </button>

          {/* Language Switcher */}
          <div className="flex items-center">
            <LanguageSwitcher />
          </div>

          {/* Separator */}
          <div
            className="hidden lg:block lg:h-6 lg:w-px lg:bg-white/10"
            aria-hidden="true"
          />

          {/* Profile link to settings */}
          <Link
            href="/settings"
            title={t("tooltip_profile_settings")}
            aria-label={t("tooltip_profile_settings")}
            data-testid="header-profile-link"
            className="flex items-center gap-x-4 group rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/60"
          >
            <div className="relative">
              <motion.div 
                whileHover={{ scale: 1.05 }}
                className="flex items-center justify-center h-10 w-10 rounded-xl bg-gradient-to-br from-blue-500 to-purple-600 text-sm font-bold text-white shadow-lg border border-white/20 overflow-hidden"
              >
                {preferences?.avatarUrl ? (
                  <img src={preferences.avatarUrl} alt={t("avatar_alt")} className="w-full h-full object-cover" />
                ) : (
                  userInitial
                )}
              </motion.div>
              <div className="absolute -bottom-1 -right-1 bg-gray-900 rounded-full p-0.5">
                <Sparkles className="w-3 h-3 text-yellow-400" />
              </div>
            </div>
            <span className="hidden lg:flex lg:flex-col lg:items-start">
              <span className="text-sm font-bold leading-5 text-white group-hover:text-blue-400 transition-colors">
                {preferences?.displayName || t('profile')}
              </span>
              <span className="text-xs font-medium text-gray-500 truncate w-32">
                {userEmail}
              </span>
            </span>
          </Link>
        </div>
      </div>
    </header>

    {/* Mobile Navigation Drawer */}
    <AnimatePresence>
      {isMobileMenuOpen && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-gray-950/80 backdrop-blur-sm z-50 md:hidden"
            onClick={() => setIsMobileMenuOpen(false)}
          />
          <motion.div
            initial={{ x: "-100%" }}
            animate={{ x: 0 }}
            exit={{ x: "-100%" }}
            transition={{ type: "spring", bounce: 0, duration: 0.3 }}
            className="fixed inset-y-0 left-0 z-50 w-72 bg-gray-900 shadow-2xl md:hidden flex flex-col"
          >
            <div className="absolute right-0 top-0 -mr-12 pt-4">
              <button
                type="button"
                className="ml-1 flex h-10 w-10 items-center justify-center rounded-full focus:outline-none focus:ring-2 focus:ring-inset focus:ring-white"
                onClick={() => setIsMobileMenuOpen(false)}
              >
                <span className="sr-only">{t("aria_close_sidebar")}</span>
                <X className="h-6 w-6 text-white" aria-hidden="true" />
              </button>
            </div>
            <Sidebar />
          </motion.div>
        </>
      )}
    </AnimatePresence>

    {/* Fast 5s Quick Log Trade Modal (N) */}
    <QuickLogTradeModal
      isOpen={isQuickLogOpen}
      onClose={() => setIsQuickLogOpen(false)}
    />

    {/* Position Size & Leverage Calculator Modal */}
    <PositionCalculatorModal
      isOpen={isCalculatorOpen}
      onClose={() => setIsCalculatorOpen(false)}
    />
    </>
  );
}
