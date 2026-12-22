// Static source guards ported from the removed scripts/test_enhancements_runner.mjs.
import { it } from "vitest";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8").replace(/\r\n/g, "\n");
const s35Read = read, readSrc = read, s40Read = read;
const s53Src = (fs.readdirSync("src", { recursive: true }) as string[])
  .map((f) => `src/${f.split(path.sep).join("/")}`)
  .filter((f) => /\.(ts|tsx)$/.test(f) && !f.includes("/__tests__/") && !/\.test\.tsx?$/.test(f));

it("35f: prompt wraps the payload in <trading_data> and keeps the waterfall strings (E3)", () => {
  const code = s35Read('src/app/api/ai-coach/route.ts');
  assert.ok(code.includes('<trading_data>') && code.includes('</trading_data>'), "payload wrapped in <trading_data>");
  assert.ok(/DATA ONLY|CHỈ LÀ DỮ LIỆU/.test(code), "model told the block is data, not instructions");
  for (const s of ['inclusionai/ling-3.0-flash-fin:free', 'nex-agi/nex-n2.5-pro:free', 'liquid/lfm-2.5-2.6b:free', 'nvidia/nemotron-3.5-lightning:free',
    'for (const model of candidateModels)', 'new AbortController()', 'model: data.model || selectedModel', 'function flattenString']) {
    assert.ok(code.includes(s), `route must keep ${s}`);
  }
});

it("35g: AICoachModal maps codes to AICoach.errors.*, survives non-JSON bodies, never toasts raw errors", () => {
  const code = s35Read('src/components/AICoachModal.tsx');
  assert.ok(/try \{\s*data = await res\.json\(\);\s*\} catch/.test(code), "res.json() wrapped in try/catch");
  assert.ok(code.includes('toAiCoachErrorCode(data.error)'), "server error mapped through toAiCoachErrorCode");
  assert.ok(/: "AI_UNAVAILABLE";/.test(code), "unknown code -> AI_UNAVAILABLE");
  assert.ok(code.includes('t(`errors.${code}`)') && code.includes('t("errors.RATE_LIMITED", { seconds'), "uses AICoach.errors keys, RATE_LIMITED shows seconds");
  assert.ok(code.includes('res.headers.get("Retry-After")'), "reads Retry-After");
  assert.ok(!/toast\.error\((msg|err\.message|data\.error)/.test(code) && !/new Error\(data\.error/.test(code), "never toasts raw error text");
  assert.ok(code.includes('t("toast_login_required")'), "no-session branch kept");
  for (const s of ['formatSafeText', 'handleClearCache', 'RotateCcw']) assert.ok(code.includes(s), `modal keeps ${s}`);
});

it("E21(i): useSignedUrl batches via createSignedUrls with in-memory cache only (no localStorage/sessionStorage)", () => {
  const code = readSrc('src/hooks/useSignedUrl.ts');
  assert.ok(!/localStorage|sessionStorage/.test(code), "useSignedUrl must not touch web storage");
  assert.ok(code.includes('createSignedUrls('), "must batch with createSignedUrls");
  assert.ok(code.includes('SIGNED_URL_TTL_SECONDS'), "must use 1h TTL constant");
  assert.ok(code.includes('new Map'), "must cache in memory");
});

it("53a: supabase-js is imported only at the allowed sites", () => {
  const allowed = ['src/lib/supabase.ts', 'src/app/api/ai-coach/route.ts', 'src/store/useAuthStore.ts', 'src/lib/telegram/server.ts'];
  const hits = s53Src.filter((f) => /from\s+['"]@supabase\/supabase-js['"]/.test(s40Read(f)));
  for (const f of hits) assert.ok(allowed.includes(f), `unexpected supabase-js import in ${f}`);
  const auth = s40Read('src/store/useAuthStore.ts').match(/import\s*\{([^}]*)\}\s*from\s*['"]@supabase\/supabase-js['"]/);
  assert.ok(auth && auth[1].trim() === 'User', 'useAuthStore imports only User');
});

it("53b: createClient( only in supabase.ts, the AI route and the Telegram server module", () => {
  const hits = s53Src.filter((f) => s40Read(f).includes('createClient('));
  assert.deepStrictEqual(hits.sort(), ['src/app/api/ai-coach/route.ts', 'src/lib/supabase.ts', 'src/lib/telegram/server.ts']);
});

it("fetch( call sites are allow-listed; /api/ai-coach only from AICoachModal", () => {
  const allowed = ["src/app/api/ai-coach/route.ts", "src/components/AICoachModal.tsx", "src/lib/imageCompressor.ts",
    "src/components/TelegramCard.tsx", "src/lib/telegram/notify.ts", "src/lib/telegram/server.ts"];
  const sites = s53Src.filter((f) => /(?<![\w.])fetch\(/.test(read(f)));
  assert.deepStrictEqual(sites.filter((f) => !allowed.includes(f)), []);
  assert.deepStrictEqual(s53Src.filter((f) => read(f).includes('fetch("/api/ai-coach"')), ["src/components/AICoachModal.tsx"]);
});

it("NEXT_PUBLIC_SUPABASE is read only by lib/supabase.ts and the AI route", () => {
  const hits = s53Src.filter((f) => read(f).includes("NEXT_PUBLIC_SUPABASE"));
  assert.deepStrictEqual(hits.sort(), ["src/app/api/ai-coach/route.ts", "src/lib/supabase.ts", "src/lib/telegram/server.ts"]);
});
