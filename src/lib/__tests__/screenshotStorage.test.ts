// Ported from the removed scripts/test_enhancements_runner.mjs (dot 1 cleanup).
import { it } from "vitest";
import assert from "node:assert";
import * as shotLib from "@/lib/screenshotStorage";

it("E1b: pathFromLegacyUrl converts legacy public URL to path (drops query, matches 012 backfill)", () => {
  const { pathFromLegacyUrl } = shotLib;
  const base = 'https://abc.supabase.co/storage/v1/object/public/trade-screenshots/';
  assert.strictEqual(pathFromLegacyUrl(base + 'u-1/1700000000000.webp'), 'u-1/1700000000000.webp');
  assert.strictEqual(pathFromLegacyUrl(base + 'u-1/1700000000000.webp?t=123'), 'u-1/1700000000000.webp');
  assert.strictEqual(pathFromLegacyUrl(base + 'u-1/playbook_17.webp#x'), 'u-1/playbook_17.webp');
  // Encoded chars are NOT decoded (client mirrors SQL backfill; SQL asserts no '%').
  assert.strictEqual(pathFromLegacyUrl(base + 'u-1/a%20b.webp'), 'u-1/a%20b.webp');
  // Signed URL form also maps to its path (never stored, but GC/guards stay robust).
  assert.strictEqual(pathFromLegacyUrl('https://abc.supabase.co/storage/v1/object/sign/trade-screenshots/u-1/x.webp?token=abc'), 'u-1/x.webp');
});

it("E1b: pathFromLegacyUrl is idempotent for bare paths and returns null for foreign/empty/data inputs", () => {
  const { pathFromLegacyUrl } = shotLib;
  const p = 'u-1/1700000000000-ab12cd34.webp';
  assert.strictEqual(pathFromLegacyUrl(p), p);
  assert.strictEqual(pathFromLegacyUrl(pathFromLegacyUrl(p)), p);
  assert.strictEqual(pathFromLegacyUrl(null), null);
  assert.strictEqual(pathFromLegacyUrl(undefined), null);
  assert.strictEqual(pathFromLegacyUrl(''), null);
  assert.strictEqual(pathFromLegacyUrl('   '), null);
  assert.strictEqual(pathFromLegacyUrl('https://abc.supabase.co/storage/v1/object/public/avatars/u-1/a.png'), null);
  assert.strictEqual(pathFromLegacyUrl('https://example.com/trade.png'), null);
  assert.strictEqual(pathFromLegacyUrl('https://abc.supabase.co/storage/v1/object/public/trade-screenshots/'), null);
  assert.strictEqual(pathFromLegacyUrl('data:image/png;base64,AAAA'), null);
  assert.strictEqual(pathFromLegacyUrl('blob:http://localhost/123'), null);
  assert.strictEqual(pathFromLegacyUrl('no-folder.webp'), null);
  assert.strictEqual(pathFromLegacyUrl('u-1/../u-2/x.webp'), null);
});

it("E1b: buildScreenshotPath yields {userId}/{nonce}.{ext} and {userId}/{ts}-{hex}.{ext} when auto-generated", () => {
  const { buildScreenshotPath, SCREENSHOT_BUCKET } = shotLib;
  const uid = '3f1c2b9a-0000-4000-8000-123456789abc';
  assert.strictEqual(SCREENSHOT_BUCKET, 'trade-screenshots');
  assert.strictEqual(buildScreenshotPath(uid, 'webp', '1700000000000-deadbeef'), `${uid}/1700000000000-deadbeef.webp`);
  assert.match(buildScreenshotPath(uid, 'webp', 'fixed'), new RegExp(`^${uid}/fixed\\.webp$`));
  const auto = buildScreenshotPath(uid, 'webp');
  assert.match(auto, new RegExp(`^${uid}/\\d+-[0-9a-f]+\\.webp$`));
  assert.match(auto, /^[0-9A-Za-z\-/._]+$/);
  assert.notStrictEqual(buildScreenshotPath(uid, 'webp'), buildScreenshotPath(uid, 'webp'));
  assert.strictEqual(shotLib.pathFromLegacyUrl(auto), auto);
  assert.throws(() => buildScreenshotPath('', 'webp'));
  assert.throws(() => buildScreenshotPath('a/b', 'webp'));
  assert.throws(() => buildScreenshotPath(uid, 'we/bp'));
});

it("E1b: needsSignedUrlRefresh refreshes when < 10 minutes remain (TTL 1h)", () => {
  const { needsSignedUrlRefresh, SIGNED_URL_TTL_SECONDS } = shotLib;
  const now = 1_000_000;
  assert.strictEqual(SIGNED_URL_TTL_SECONDS, 3600);
  assert.strictEqual(needsSignedUrlRefresh(undefined, now), true);
  assert.strictEqual(needsSignedUrlRefresh(now + 3600 * 1000, now), false);
  assert.strictEqual(needsSignedUrlRefresh(now + 11 * 60 * 1000, now), false);
  assert.strictEqual(needsSignedUrlRefresh(now + 9 * 60 * 1000, now), true);
});
