import { useEffect } from "react";

/** Same split as MobileBottomNav's `md:hidden`: Tailwind `md` starts at 768px. */
const PHONE_QUERY = "(max-width: 767px)";

/**
 * Opens Quick Log for `?log=1` (the home screen shortcut), then drops the parameter
 * so refresh or back does not reopen it. Header and MobileBottomNav both call this;
 * only the one matching the screen width reacts.
 */
export function useQuickLogDeepLink(
  surface: "desktop" | "phone",
  signedIn: boolean,
  open: () => void,
): void {
  useEffect(() => {
    if (!signedIn) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("log") !== "1") return;
    if (window.matchMedia(PHONE_QUERY).matches !== (surface === "phone")) return;
    url.searchParams.delete("log");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    open();
  }, [surface, signedIn, open]);
}
