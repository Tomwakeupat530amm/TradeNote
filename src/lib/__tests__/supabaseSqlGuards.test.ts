// Ported from the removed scripts/test_enhancements_runner.mjs (dot 1 cleanup).
import { it } from "vitest";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import s39Os from "node:os";
import { execFileSync } from "node:child_process";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
const s39Read = read;
const schemaSqlPath = path.join(ROOT, "supabase/schema.snapshot.sql");
const coreTables = ["accounts", "trades", "daily_reviews", "notifications", "user_preferences", "playbooks", "periodic_reviews"];
const S39_ROOT = ROOT;
const s39Exec = execFileSync;
const s39Code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, " ").split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
const S39_PATCHES = ["050_trading_day_fn", "051_user_preferences_ensure_row", "052_hard_stop_trigger", "053_hard_stop_config_lock"];
const s39Up: Record<string, string> = Object.fromEntries(S39_PATCHES.map((p) => [p, read(`supabase/patches/${p}.sql`)]));
const s39P052 = s39Code(s39Up["052_hard_stop_trigger"]);

function p1SnapshotStatements() {
  const raw = fs.readFileSync(schemaSqlPath, 'utf8');
  const code = raw.split('\n').map((l) => l.replace(/--.*$/, '')).join('\n');
  return code.split(';').map((st) => st.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

it("P1 snapshot: every UPDATE policy (public tables + storage.objects) has WITH CHECK", () => {
  const stmts = p1SnapshotStatements();
  const updates = stmts.filter((st) => /^CREATE POLICY\b.*\bFOR UPDATE\b/i.test(st));
  assert.ok(updates.length >= 9, `expected >= 9 UPDATE policies (7 tables + 2 storage), got ${updates.length}`);
  for (const st of updates) {
    assert.ok(/\bWITH CHECK\b/i.test(st), `UPDATE policy without WITH CHECK: ${st.slice(0, 120)}`);
  }
  for (const table of coreTables) {
    const hit = updates.find((st) => new RegExp(`\\bON public\\.${table}\\b`, 'i').test(st));
    assert.ok(hit, `missing UPDATE policy for ${table}`);
    assert.ok(/WITH CHECK \(auth\.uid\(\) = user_id\)/i.test(hit), `${table} UPDATE policy must WITH CHECK (auth.uid() = user_id)`);
  }
});

it("P1 snapshot: no GRANT statement (incl. ALTER DEFAULT PRIVILEGES, sequences) contains anon; REVOKE ... FROM anon present", () => {
  const stmts = p1SnapshotStatements();
  const grants = stmts.filter((st) => /\bGRANT\b/i.test(st));
  assert.ok(grants.length > 0, "snapshot must still contain GRANT statements");
  for (const st of grants) {
    assert.ok(!/\banon\b/i.test(st), `GRANT containing anon: ${st}`);
  }
  assert.ok(stmts.some((st) => /^REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon$/i.test(st)), "must REVOKE ALL tables FROM anon");
  assert.ok(stmts.some((st) => /^REVOKE TRUNCATE, TRIGGER, REFERENCES ON ALL TABLES IN SCHEMA public FROM authenticated$/i.test(st)), "must REVOKE TRUNCATE/TRIGGER/REFERENCES FROM authenticated");
  assert.ok(stmts.some((st) => /^REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon$/i.test(st)), "must REVOKE EXECUTE functions FROM PUBLIC, anon");
});

it("P1 snapshot: DELETE policy on user_preferences, composite FK, screenshot_path and private trade-screenshots bucket", () => {
  const stmts = p1SnapshotStatements();
  assert.ok(stmts.some((st) => /^CREATE POLICY .* ON public\.user_preferences FOR DELETE USING \(auth\.uid\(\) = user_id\)$/i.test(st)), "user_preferences DELETE policy missing");
  const all = stmts.join(';\n');
  assert.ok(/CONSTRAINT accounts_id_user_id_key UNIQUE \(id, user_id\)/i.test(all), "accounts UNIQUE (id, user_id) missing");
  assert.ok(/CONSTRAINT trades_account_user_fk FOREIGN KEY \(account_id, user_id\) REFERENCES public\.accounts \(id, user_id\)/i.test(all), "trades composite FK missing");
  assert.ok(/\bscreenshot_path TEXT\b/i.test(all), "trades.screenshot_path missing");
  assert.ok(/\('trade-screenshots', 'trade-screenshots', false\)/.test(all), "trade-screenshots bucket must be private");
  assert.ok(!/"Anyone can view screenshots" ON storage\.objects FOR SELECT/i.test(all), "public SELECT policy on screenshots must be gone");
  assert.ok(/CREATE POLICY trade_screenshots_owner_select ON storage\.objects FOR SELECT TO authenticated USING \(bucket_id = 'trade-screenshots' AND \(storage\.foldername\(name\)\)\[1\] = auth\.uid\(\)::text\)/i.test(all), "owner-prefix SELECT policy missing");
});

it("39f: every allowed-column array in patch 052 equals hard_stop.golden.json meta.allowedColumns (single source)", () => {
  const meta = JSON.parse(s39Read('test-fixtures/golden/hard_stop.golden.json')).meta.allowedColumns;
  const arrays = [...s39P052.matchAll(/c_allowed\s+CONSTANT text\[\] := ARRAY\[([^\]]*)\]/g)].map((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
  assert.strictEqual(arrays.length, 2, "decide + trigger arrays");
  for (const a of arrays) assert.deepStrictEqual(a, meta);
  assert.ok(meta.includes('risk_is_estimated') && !meta.includes('pnl') && !meta.includes('date') && !meta.includes('account_id'));
});

it("39j: gen_sql_golden --check is green; generated SQL carries hash + n and RAISEs on mismatch", () => {
  const out = s39Exec(process.execPath, [path.join(S39_ROOT, 'scripts/gen_sql_golden.mjs'), '--check'], { encoding: 'utf8' });
  assert.ok(/--check: OK/.test(out), out);
  const counts = /hard_stop (\d+) cases \(run (\d+), override (\d+), skip (\d+)\)/.exec(out);
  assert.ok(counts && Number(counts[1]) === Number(counts[2]) + Number(counts[3]) + Number(counts[4]), "every case classified");
  for (const [f, golden] of [['trading_day', 'trading_day'], ['hard_stop', 'hard_stop'], ['hard_stop_config_lock', 'hard_stop_config_lock']]) {
    const sql = s39Read(`supabase/tests/${f}_golden.generated.sql`);
    const n = JSON.parse(s39Read(`test-fixtures/golden/${golden}.golden.json`)).cases.length;
    assert.ok(/-- source-sha256: [0-9a-f]{64}/.test(sql), `${f}: hash`);
    assert.ok(new RegExp(`-- cases: ${n}\\b`).test(sql), `${f}: n = ${n}`);
    assert.ok(/RAISE EXCEPTION '\w+ golden FAIL/.test(sql) && /RAISE NOTICE '\w+ golden PASS %\/%'/.test(sql), `${f}: RAISE on mismatch, PASS n/n`);
  }
});

it("39q: schema.snapshot.sql P5 blocks equal the patch bodies verbatim (header comments + schema_migrations row excluded)", () => {
  const snap = s39Read('supabase/schema.snapshot.sql');
  const patches = [...S39_PATCHES, "115_hard_stop_allow_insert"];
  const marks = patches.map((p) => snap.indexOf(`-- ---- patch ${p.slice(0, 3)}:`));
  marks.forEach((m, i) => assert.ok(m > 0, `${patches[i]} marker`));
  const problems: string[] = [];
  patches.forEach((p, i) => {
    const seg = snap.slice(snap.indexOf('\n', marks[i]) + 1, marks[i + 1] ?? snap.length).trimEnd();
    const lines = (s39Up[p] ?? s39Read(`supabase/patches/${p}.sql`).replace(/\r\n/g, '\n')).split('\n');
    let k = 0;
    while (k < lines.length && (lines[k].startsWith('--') || lines[k].trim() === '')) k++;
    const rest = lines.slice(k).join('\n');
    const body = rest.slice(0, rest.indexOf('INSERT INTO public.schema_migrations')).trimEnd();
    if (seg !== body) problems.push(p);
  });
  assert.deepStrictEqual(problems, []);
});

it("39k: gen_sql_golden --check FAILS on an unclassified golden case and on hash drift (self-test in a temp copy)", () => {
  const tmp = fs.mkdtempSync(path.join(s39Os.tmpdir(), 'p5-golden-'));
  try {
    const gdir = path.join(tmp, 'golden');
    fs.mkdirSync(gdir);
    for (const f of ['trading_day.golden.json', 'hard_stop.golden.json', 'hard_stop.server_overrides.json', 'hard_stop_config_lock.golden.json']) {
      fs.copyFileSync(path.join(S39_ROOT, 'test-fixtures/golden', f), path.join(gdir, f));
    }
    const run = () => {
      try {
        s39Exec(process.execPath, [path.join(S39_ROOT, 'scripts/gen_sql_golden.mjs'), '--check', '--golden-dir', gdir, '--harness-dir', path.join(tmp, 'no', 'harness')], { encoding: 'utf8', stdio: 'pipe' });
        return { code: 0, out: '' };
      } catch (err) {
        const e = err as { status: number; stdout: string; stderr: string };
        return { code: e.status, out: `${e.stdout}${e.stderr}` };
      }
    };
    assert.strictEqual(run().code, 0, "unchanged copy passes");
    const sidePath = path.join(gdir, 'hard_stop.server_overrides.json');
    const side = JSON.parse(fs.readFileSync(sidePath, 'utf8'));
    const first = Object.keys(side.cases)[0];
    delete side.cases[first];
    fs.writeFileSync(sidePath, JSON.stringify(side, null, 2));
    const r1 = run();
    assert.ok(r1.code === 1 && /unclassified golden case/.test(r1.out), `unclassified -> exit 1: ${r1.out}`);
    fs.copyFileSync(path.join(S39_ROOT, 'test-fixtures/golden/hard_stop.server_overrides.json'), sidePath);
    const tdPath = path.join(gdir, 'trading_day.golden.json');
    const td = JSON.parse(fs.readFileSync(tdPath, 'utf8'));
    td.cases[0].expected = '1999-01-01';
    fs.writeFileSync(tdPath, JSON.stringify(td, null, 2));
    const r2 = run();
    assert.ok(r2.code === 1 && /stale generated file/.test(r2.out), `hash drift -> exit 1: ${r2.out}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
