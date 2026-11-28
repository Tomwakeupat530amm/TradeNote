// Static source guards ported from the removed scripts/test_enhancements_runner.mjs.
import { it } from "vitest";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8").replace(/\r\n/g, "\n");
const s36Read = read;
const s36Exists = (rel: string) => fs.existsSync(path.join(process.cwd(), rel));
const s36Keys = (obj: object, prefix = ''): string[] => Object.entries(obj || {}).flatMap(([k, v]) =>
  v && typeof v === 'object' ? s36Keys(v, `${prefix}${k}.`) : [`${prefix}${k}`]);
const S36_AUTH_KEYS = [
  'brand', 'subtitleLogin', 'subtitleSignup', 'welcomeBack', 'accountCreated', 'emailLabel', 'emailPlaceholder',
  'passwordLabel', 'forgotPassword', 'forgotNeedEmail', 'forgotSent', 'processing', 'signIn', 'createAccount',
  'notMember', 'haveAccount', 'switchToSignup', 'switchToLogin', 'checkEmailTitle', 'checkEmailBody', 'resend',
  'resendDone', 'backToLogin', 'errors.invalidCredentials', 'errors.emailNotConfirmed', 'errors.rateLimited',
  'errors.weakPassword', 'errors.generic', 'reset.title', 'reset.newPassword', 'reset.confirmPassword',
  'reset.submit', 'reset.tooShort', 'reset.mismatch', 'reset.failed', 'reset.success', 'reset.expired',
];

it("B2/P2-AC7: Auth.* namespace has every used key and 100% EN/VI parity; AICoach.errors has EN/VI parity", () => {
  const en = JSON.parse(s36Read('messages/en.json'));
  const vi = JSON.parse(s36Read('messages/vi.json'));
  assert.ok(en.Auth && vi.Auth, "Auth namespace must exist in en.json and vi.json");
  const enKeys = s36Keys(en.Auth).sort();
  const viKeys = s36Keys(vi.Auth).sort();
  assert.deepStrictEqual(enKeys, viKeys, "Auth.* keys must match between EN and VI");
  for (const k of S36_AUTH_KEYS) assert.ok(enKeys.includes(k), `Auth.${k} missing`);
  assert.ok(en.AICoach && en.AICoach.errors && vi.AICoach && vi.AICoach.errors, "AICoach.errors must exist in EN and VI");
  assert.deepStrictEqual(s36Keys(en.AICoach.errors).sort(), s36Keys(vi.AICoach.errors).sort(), "AICoach.errors EN/VI parity");
});

it("B2/S7: auth page uses useTranslations('Auth') + @/i18n/routing, no raw Supabase error text, no hard-coded English JSX", () => {
  const src = s36Read('src/app/[locale]/auth/page.tsx');
  assert.ok(/useTranslations\(["']Auth["']\)/.test(src), "auth page must use useTranslations('Auth')");
  assert.ok(/from ["']@\/i18n\/routing["']/.test(src), "auth page must import navigation from @/i18n/routing");
  assert.ok(!/from ["']next\/navigation["']/.test(src), "auth page must not import next/navigation");
  assert.ok(!/err(or)?\.message/.test(src), "auth page must not surface error.message");
  for (const lit of ['Sign in to your journal', 'Email address', 'Create Account', 'Not a member', 'Account created successfully', 'Processing...']) {
    assert.ok(!src.includes(lit), `hard-coded English literal left in auth page: "${lit}"`);
  }
});

it("B3/B4: signup sends emailRedirectTo + check-email state with resend; forgot password redirects to /{locale}/auth/reset", () => {
  const src = s36Read('src/app/[locale]/auth/page.tsx');
  assert.ok(/signUp\(\{[\s\S]*?emailRedirectTo/.test(src), "signUp must pass options.emailRedirectTo");
  assert.ok(/auth\.resend\(\{[\s\S]*?type:\s*["']signup["']/.test(src), "check-email state must offer auth.resend({ type: 'signup' })");
  assert.ok(/data\.session/.test(src), "signup must branch on data.session (confirmation required)");
  assert.ok(/resetPasswordForEmail\([\s\S]*?\/auth\/reset/.test(src), "forgot password must redirect to /{locale}/auth/reset");
  assert.ok(/user_already_exists|email_exists/.test(src), "existing-account signup must map to the neutral check-email path");
});

it("B4: reset page exists, uses PASSWORD_RECOVERY flag or getSession, updateUser, then signOut + /auth", () => {
  assert.ok(s36Exists('src/app/[locale]/auth/reset/page.tsx'), "src/app/[locale]/auth/reset/page.tsx must exist");
  const src = s36Read('src/app/[locale]/auth/reset/page.tsx');
  assert.ok(/passwordRecovery/.test(src) && /getSession\(\)/.test(src), "reset page must check passwordRecovery flag OR getSession()");
  assert.ok(/updateUser\(\{\s*password\s*\}\)/.test(src), "reset page must call updateUser({ password })");
  assert.ok(/signOut\(\)[\s\S]*?push\(["']\/auth["']\)/.test(src), "reset page must signOut then push('/auth')");
  assert.ok(/from ["']@\/i18n\/routing["']/.test(src) && !/from ["']next\/navigation["']/.test(src), "reset page must use @/i18n/routing");
  const store = s36Read('src/store/useAuthStore.ts');
  assert.ok(/PASSWORD_RECOVERY/.test(store) && /passwordRecovery:\s*true/.test(store), "useAuthStore must set passwordRecovery on PASSWORD_RECOVERY");
});

it("B5/S7: AuthProvider uses ONE public-path list [/auth, /auth/reset] for render-null AND redirect; AppShell bypass after hooks", () => {
  const ap = s36Read('src/components/AuthProvider.tsx');
  assert.ok(/PUBLIC_AUTH_PATHS[^=]*=\s*\[\s*["']\/auth["']\s*,\s*["']\/auth\/reset["']\s*\]/.test(ap), "one shared list [/auth, /auth/reset]");
  assert.ok(!/pathname\s*!==\s*["']\/auth["']/.test(ap), "no per-site pathname !== '/auth' checks (use the shared list)");
  assert.ok(/!user\s*&&\s*!isPublic\)\s*\{\s*router\.push\(["']\/auth["']\)/.test(ap), "redirect effect must use the shared list");
  assert.ok(/if\s*\(!user\s*&&\s*!isPublic\)\s*\{\s*return null;/.test(ap), "render-null check must use the shared list");
  assert.ok(/user\s*&&\s*pathname\s*===\s*["']\/auth["']\)\s*\{[\s\S]*?router\.push\(["']\/["']\)/.test(ap), "signed-in on /auth -> '/'; /auth/reset stays");
  const shell = s36Read('src/components/AppShell.tsx');
  const hookIdx = shell.indexOf('usePathname()');
  const bypassIdx = shell.search(/if\s*\(isPublicAuthPath\(pathname\)\)\s*\{\s*return <>\{children\}<\/>;/);
  assert.ok(hookIdx > 0 && bypassIdx > hookIdx, "AppShell must call usePathname() before the auth-page early return");
  const lastEffect = shell.lastIndexOf('useEffect(');
  assert.ok(lastEffect > 0 && lastEffect < bypassIdx, "AppShell early return must come after all hooks");
});

it("B5/E-B3: option F - no @supabase/ssr anywhere in package.json or auth sources", () => {
  const pkg = JSON.parse(s36Read('package.json'));
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  assert.ok(!('@supabase/ssr' in deps), "@supabase/ssr must not be added (option F)");
  for (const f of ['src/components/AuthProvider.tsx', 'src/store/useAuthStore.ts', 'src/app/[locale]/auth/page.tsx']) {
    assert.ok(!s36Read(f).includes('@supabase/ssr'), `${f} must not import @supabase/ssr`);
  }
});
