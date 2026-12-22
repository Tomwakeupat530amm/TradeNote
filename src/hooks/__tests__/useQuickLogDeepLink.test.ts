// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { useQuickLogDeepLink } from "../useQuickLogDeepLink";

function mountBoth(signedIn = true) {
  const desktop = vi.fn();
  const phone = vi.fn();
  const hook = renderHook(() => {
    useQuickLogDeepLink("desktop", signedIn, desktop);
    useQuickLogDeepLink("phone", signedIn, phone);
  });
  return { desktop, phone, hook };
}

describe("useQuickLogDeepLink", () => {
  beforeEach(() => window.history.replaceState(null, "", "/vi?log=1&tab=a"));

  it.each([
    [true, 0, 1],
    [false, 1, 0],
  ])("phone=%s: only the matching mount opens, once, and the URL is cleaned", (isPhone, d, p) => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: isPhone });
    const { desktop, phone, hook } = mountBoth();
    hook.rerender();
    expect(desktop).toHaveBeenCalledTimes(d);
    expect(phone).toHaveBeenCalledTimes(p);
    expect(window.location.pathname + window.location.search).toBe("/vi?tab=a");
  });

  it("does nothing while signed out", () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true });
    const { desktop, phone } = mountBoth(false);
    expect(desktop).not.toHaveBeenCalled();
    expect(phone).not.toHaveBeenCalled();
  });
});
