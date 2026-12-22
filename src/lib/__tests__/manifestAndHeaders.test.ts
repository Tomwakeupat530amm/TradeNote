import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import manifest from "@/app/manifest";
import nextConfig, { SECURITY_HEADERS } from "../../../next.config";

const ROOT = process.cwd();

describe("PWA manifest, icons, and security headers", () => {
  it("manifest() returns required TradeNote PWA metadata and crisp PNG icons", () => {
    const m = manifest();
    expect(m.name).toBe("TradeNote");
    expect(m.short_name).toBe("TradeNote");
    expect(m.start_url).toBe("/vi");
    expect(m.display).toBe("standalone");
    expect(m.background_color).toBe("#030712");
    expect(m.theme_color).toBe("#10b981");
    expect(m.icons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ src: "/icon-192.png", sizes: "192x192", type: "image/png" }),
        expect.objectContaining({ src: "/icon-512.png", sizes: "512x512", type: "image/png" }),
      ]),
    );
  });

  it("manifest() has one home screen shortcut that opens Quick Log", () => {
    expect(manifest().shortcuts).toEqual([
      expect.objectContaining({
        name: "Ghi lệnh",
        short_name: "Ghi lệnh",
        url: `${manifest().start_url}?log=1`,
        icons: [expect.objectContaining({ src: "/icon-192.png" })],
      }),
    ]);
  });

  it("public/icon-192.png and public/icon-512.png exist and are valid PNGs of expected dimensions", () => {
    const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    for (const [rel, expectedDim] of [
      ["public/icon-192.png", 192],
      ["public/icon-512.png", 512],
    ] as const) {
      const buf = fs.readFileSync(path.join(ROOT, rel));
      expect(buf.subarray(0, 8).equals(pngMagic), `${rel} PNG signature`).toBe(true);
      expect(buf.subarray(12, 16).toString("ascii"), `${rel} IHDR chunk`).toBe("IHDR");
      expect(buf.readUInt32BE(16), `${rel} width`).toBe(expectedDim);
      expect(buf.readUInt32BE(20), `${rel} height`).toBe(expectedDim);
    }
  });

  it("next.config.ts headers() sets safe security headers on /:path*", async () => {
    expect(typeof nextConfig.headers).toBe("function");
    const rules = await nextConfig.headers!();
    const globalRule = rules.find((r) => r.source === "/:path*");
    expect(globalRule).toBeDefined();

    const map = Object.fromEntries(globalRule!.headers.map((h) => [h.key, h.value]));
    expect(map["X-Content-Type-Options"]).toBe("nosniff");
    expect(map["X-Frame-Options"]).toBe("DENY");
    expect(map["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(map["Permissions-Policy"]).toBe("camera=(), microphone=(), geolocation=()");
    expect(SECURITY_HEADERS).toHaveLength(4);
  });

  it("patch 114 SQL enforces lock_timeout, CHECK constraints, keyset index, storage limits, and authenticated RLS without CONCURRENTLY or storage.objects deletion", () => {
    const stripSqlComments = (sql: string) =>
      sql
        .replace(/\/\*[\s\S]*?\*\//g, " ")
        .split("\n")
        .map((line) => line.replace(/--.*$/, ""))
        .join("\n");

    const up = stripSqlComments(
      fs.readFileSync(path.join(ROOT, "supabase/patches/114_db_and_storage_hardening.sql"), "utf8"),
    );
    const down = stripSqlComments(
      fs.readFileSync(path.join(ROOT, "supabase/patches/114_db_and_storage_hardening.down.sql"), "utf8"),
    );

    expect(up).toContain("BEGIN;");
    expect(up).toContain("COMMIT;");
    expect(up).toContain("SET LOCAL lock_timeout = '5s';");
    expect(up).not.toMatch(/\bCONCURRENTLY\b/i);
    expect(up).not.toMatch(/DELETE\s+FROM\s+storage\.objects/i);
    expect(down).not.toMatch(/DELETE\s+FROM\s+storage\.objects/i);

    for (const token of [
      "accounts_initial_balance_check",
      "trades_fee_check",
      "trades_lot_size_check",
      "trades_risk_amount_check",
      "trades_result_check",
      "idx_trades_account_date_id",
      "idx_accounts_user",
      "trades_account_id_fkey",
      "account_payouts_account_id_fkey",
      "file_size_limit = 5242880",
      "TO authenticated",
      "'114'",
      "'db_and_storage_hardening'",
    ]) {
      expect(up, `missing ${token} in patch 114`).toContain(token);
    }
  });
});
