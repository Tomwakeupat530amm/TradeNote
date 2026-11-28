// Static source guards ported from the removed scripts/test_enhancements_runner.mjs.
import { it } from "vitest";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8").replace(/\r\n/g, "\n");

const s39Code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, " ").split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
const S39_PATCHES = ["050_trading_day_fn", "051_user_preferences_ensure_row", "052_hard_stop_trigger", "053_hard_stop_config_lock"];
const s39Up: Record<string, string> = Object.fromEntries(S39_PATCHES.map((p) => [p, read(`supabase/patches/${p}.sql`)]));
const s39Down: Record<string, string> = Object.fromEntries(S39_PATCHES.map((p) => [p, read(`supabase/patches/${p}.down.sql`)]));
const s39P052 = s39Code(s39Up["052_hard_stop_trigger"]);
function s39Functions(code: string) {
  const re = /CREATE OR REPLACE FUNCTION public\.(\w+)\s*\(([\s\S]*?)\)\s*RETURNS([\s\S]*?)AS \$fn\$([\s\S]*?)\$fn\$;/g;
  return [...code.matchAll(re)].map((m) => ({ name: m[1], header: m[3], body: m[4] }));
}
const s39AllFns = S39_PATCHES.flatMap((p) => s39Functions(s39Code(s39Up[p])).map((f) => ({ ...f, patch: p })));
const s39Bodyof = (name: string) => s39AllFns.find((f) => f.name === name)?.body ?? "";
const S39_EXPECTED_FNS = [
  'trading_day', 'user_preferences_ensure_row', 'hard_stop_decide', 'hard_stop_evaluate', 'hard_stop_trades_trg',
  'hard_stop_config_decide', 'hard_stop_prefs_config_decide', 'hard_stop_config_accounts_trg', 'hard_stop_config_prefs_trg',
];

it("39b: every new function has SET search_path = '' and REVOKE ALL ... FROM PUBLIC, anon, authenticated (D-5)", () => {
  assert.deepStrictEqual(s39AllFns.map((f) => f.name).sort(), [...S39_EXPECTED_FNS].sort(), "function set of patches 050-053");
  const problems: string[] = [];
  for (const f of s39AllFns) {
    if (!/SET search_path = ''/.test(f.header)) problems.push(`${f.name}: search_path`);
    const code = s39Code(s39Up[f.patch]);
    if (!new RegExp(`REVOKE ALL ON FUNCTION public\\.${f.name}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`).test(code)) problems.push(`${f.name}: REVOKE`);
    if (new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f.name}\\b`).test(code)) problems.push(`${f.name}: GRANT EXECUTE`);
  }
  assert.deepStrictEqual(problems, []);
});

it("39e: trg_hard_stop DELETE branches RETURN OLD (never NEW); trigger is BEFORE INSERT OR UPDATE OR DELETE on public.trades", () => {
  const body = s39Bodyof('hard_stop_trades_trg');
  const branches = [...body.matchAll(/TG_OP = 'DELETE'[^\n]*THEN\s*\n\s*RETURN (\w+);/g)].map((m) => m[1]);
  assert.ok(branches.length >= 4, `expected >= 4 DELETE return branches, got ${branches.length}`);
  assert.deepStrictEqual([...new Set(branches)], ['OLD']);
  assert.ok(/CREATE TRIGGER trg_hard_stop\s+BEFORE INSERT OR UPDATE OR DELETE ON public\.trades\s+FOR EACH ROW EXECUTE FUNCTION public\.hard_stop_trades_trg\(\);/.test(s39P052));
  assert.ok(/IF pg_trigger_depth\(\) > 1 THEN/.test(body), "cascade exemption pg_trigger_depth() > 1");
  assert.ok(/IF v_uid IS NULL THEN\s+RAISE NOTICE/.test(body), "D5 admin bypass with NOTICE");
});

it("39g: S13 no cross-user oracle: triggers pass p_user := auth.uid() (never NEW/OLD.user_id) and return early for foreign rows", () => {
  const problems: string[] = [];
  for (const t of ['hard_stop_trades_trg', 'hard_stop_config_accounts_trg', 'hard_stop_config_prefs_trg']) {
    const body = s39Bodyof(t);
    if (!/v_uid\s+uuid := auth\.uid\(\);/.test(body)) problems.push(`${t}: v_uid := auth.uid()`);
    const calls = [...body.matchAll(/public\.hard_stop_evaluate\(([^,]+),/g)].map((m) => m[1].trim());
    if (calls.length === 0 || calls.some((c) => c !== 'v_uid')) problems.push(`${t}: hard_stop_evaluate first arg ${JSON.stringify(calls)}`);
    if (/hard_stop_evaluate\(\s*(NEW|OLD)\.user_id/.test(body)) problems.push(`${t}: user_id from row`);
    if (!/(OLD|NEW)\.user_id IS DISTINCT FROM v_uid/.test(body)) problems.push(`${t}: early return for foreign rows`);
  }
  if (!/WHERE a\.id = p_account AND a\.user_id = p_user;/.test(s39Bodyof('hard_stop_evaluate'))) problems.push('hard_stop_evaluate: account scoped to p_user');
  if (!/t\.user_id = p_user/.test(s39Bodyof('hard_stop_evaluate'))) problems.push('hard_stop_evaluate: trades scoped to p_user');
  if (/'STATUS'[\s\S]*?pg_advisory_xact_lock/.test(s39Bodyof('hard_stop_evaluate').split("IF v_op IN ('INSERT', 'UPDATE', 'DELETE') THEN")[0])) problems.push('STATUS path takes a lock');
  assert.deepStrictEqual(problems, []);
});

it("39h: patch 051 never blocks signup (ON CONFLICT DO NOTHING + EXCEPTION WHEN OTHERS THEN RAISE WARNING, no RAISE EXCEPTION)", () => {
  const code = s39Code(s39Up['051_user_preferences_ensure_row']);
  const body = s39Bodyof('user_preferences_ensure_row');
  assert.ok(/ON CONFLICT \(user_id\) DO NOTHING/.test(body) && /EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING/.test(body));
  assert.ok(!/RAISE EXCEPTION/.test(code));
  assert.ok(/AFTER INSERT ON auth\.users/.test(code), "trigger AFTER INSERT ON auth.users");
  assert.ok(!/DELETE FROM public\.user_preferences/.test(s39Code(s39Down['051_user_preferences_ensure_row'])), "down keeps rows");
});
