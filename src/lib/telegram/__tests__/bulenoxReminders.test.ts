import { describe, expect, it } from "vitest";
import { bulenoxReminders, type ReminderAccount } from "@/lib/telegram/bulenoxReminders";
import type { PayoutProgram } from "@/store/useAccountStore";

const account = (extra: Partial<ReminderAccount> = {}, payoutProgram: PayoutProgram = "bulenox_master"): ReminderAccount => ({
  id: "a",
  name: "Master 50K",
  type: "Bulenox - Funded",
  initialBalance: 50_000,
  rules: { payoutProgram, trailingMaxDrawdown: 2500, drawdownMode: "Intraday", trailingLockMode: "starting_balance_plus" },
  createdAt: "2026-01-01T00:00:00Z",
  ...extra,
});
// Ten $360 days, 2026-12-09..18: eligible for $1,000.
const trades = Array.from({ length: 10 }, (_, i) => ({ accountId: "a", pnl: 360, date: `2026-12-${String(9 + i).padStart(2, "0")}T12:00:00Z` }));
const run = (now: string, acc = account(), own = trades, sent: Record<string, unknown> | null = null) =>
  bulenoxReminders({ accounts: [acc], trades: own, payouts: [], tz: "UTC", now: new Date(now), locale: "vi", sent });
const keys = (r: ReturnType<typeof run>) => r.map((x) => x.key);

describe("inactivity", () => {
  it("is silent at 4 days and warns at 5", () => {
    expect(run("2026-12-22T14:00:00Z")).toEqual([]);
    const [r] = run("2026-12-23T14:00:00Z");
    expect(r).toMatchObject({ key: "bulenox_inactive", date: "2026-12-23" });
    expect(r.text).toContain("Master 50K: 5 ngày chưa ghi lệnh");
  });

  it("covers Momentum, and counts from creation when nothing was ever logged", () => {
    expect(keys(run("2026-12-23T14:00:00Z", account({}, "bulenox_momentum"), []))).toEqual(["bulenox_inactive"]);
    expect(run("2026-12-23T14:00:00Z", account({ createdAt: "2026-12-20T00:00:00Z" }), [])).toEqual([]);
    expect(run("2026-12-23T14:00:00Z", account({ createdAt: undefined }), [])).toEqual([]);
  });

  it("ignores Qualification and archived accounts", () => {
    expect(run("2026-12-24T14:00:00Z", account({ type: "Bulenox - Challenge" }))).toEqual([]);
    const archived = account();
    archived.rules = { ...archived.rules, archived: true };
    expect(run("2026-12-24T14:00:00Z", archived)).toEqual([]);
  });
});

describe("Friday payout cutoff", () => {
  it("fires on Friday in Chicago only", () => {
    const [r] = run("2026-12-18T14:00:00Z");
    expect(r).toMatchObject({ key: "bulenox_friday_payout", date: "2026-12-18" });
    expect(r.text).toContain("23:59 CT");
    expect(r.text).toContain("$1,000");
    expect(r.text).toContain("$900");
    expect(run("2026-12-17T14:00:00Z")).toEqual([]);
    // Saturday in UTC, still Friday in Chicago.
    expect(keys(run("2026-12-19T03:00:00Z"))).toEqual(["bulenox_friday_payout"]);
  });

  it("is silent when a broker match leaves the history incomplete", () => {
    const acc = account();
    acc.rules = { ...acc.rules, brokerMatch: { at: "2026-12-10T00:00:00Z", balance: 53_600 } } as ReminderAccount["rules"];
    expect(run("2026-12-18T14:00:00Z", acc)).toEqual([]);
  });

  it("does not send the same key twice on one CT date", () => {
    expect(run("2026-12-18T14:00:00Z", account(), trades, { bulenox_friday_payout: "2026-12-18" })).toEqual([]);
    expect(run("2026-12-23T14:00:00Z", account(), trades, { bulenox_inactive: "2026-12-23" })).toEqual([]);
    expect(keys(run("2026-12-24T14:00:00Z", account(), trades, { bulenox_inactive: "2026-12-23" }))).toEqual(["bulenox_inactive"]);
  });

  it("excludes Fast Track from Friday cutoff but keeps it in inactivity warnings", () => {
    const fastTrack = account({ name: "Fast Track 50K" }, "bulenox_fast_track");
    expect(run("2026-12-18T14:00:00Z", fastTrack, trades)).toEqual([]);
    expect(keys(run("2026-12-23T14:00:00Z", fastTrack, trades))).toEqual(["bulenox_inactive"]);
  });
});
