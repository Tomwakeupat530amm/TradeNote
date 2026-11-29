-- Patch 100 - v2_drop_removed_features (SPEC TradeNote v2, 28-11-26).
-- DESTRUCTIVE-OK: chủ chốt SPEC 28-11: bỏ bảng của tính năng đã gỡ, xoá lệnh + tài khoản cũ, giữ đăng nhập.
--
-- ============================== ĐỌC TRƯỚC KHI CHẠY ==============================
-- 1. XOÁ DỮ LIỆU CỦA MỌI NGƯỜI DÙNG (đăng ký công khai: gồm cả bạn bè), không riêng chủ.
--    Chạy probes/100_v2_counts_readonly.sql TRƯỚC và xem số dòng từng người.
-- 2. Xoá: mọi lệnh (trades), mọi tài khoản giao dịch (accounts, cả prop lẫn personal), và bốn bảng
--    playbooks, daily_reviews, periodic_reviews, notifications.
--    Giữ: auth.users (đăng nhập), user_preferences, ai_coach_usage, Hard Stop (050-053), RLS.
-- 3. ẢNH TRONG STORAGE KHÔNG ĐƯỢC SAO LƯU BẰNG SQL. Sau khi xoá lệnh, nút "Dọn ảnh mồ côi" trong app
--    sẽ XOÁ HẲN ảnh của các lệnh đó. Tải bucket trade-screenshots về trước, hoặc xác nhận ảnh bỏ được.
--    Ảnh playbook_* công cụ dọn không đụng; liệt kê để xoá tay:
--      SELECT user_id, image_url FROM backup_v2.playbooks WHERE image_url IS NOT NULL;
-- 4. Chỉ chạy khi bản app v2 đã chạy ổn trên live. Backup Dashboard/pg_dump trước (xem README).
--    Chạy bằng role postgres trong SQL Editor (trigger Hard Stop bỏ qua khi auth.uid() NULL).
-- ================================================================================
--
-- Sao lưu: schema backup_v2 (không phải public, thu hồi mọi quyền của anon/authenticated, bật RLS).
-- Một giao dịch. Khoá bằng schema_migrations '100': đã có thì KHÔNG làm gì (chạy lại không xoá dữ liệu mới).
-- Bản sao đã có sẵn không bị ghi đè; khác nguồn thì DỪNG. Đường lui: 100_v2_drop_removed_features.down.sql.

BEGIN;

DO $$
DECLARE
  t text;
  v_src bigint;
  v_bak bigint;
  v_diff boolean;
BEGIN
  IF to_regclass('public.schema_migrations') IS NULL THEN
    RAISE EXCEPTION '100 DỪNG: chưa có public.schema_migrations (chạy 000 trước).';
  END IF;
  IF EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '100') THEN
    RAISE NOTICE '100 đã áp: không làm gì.';
    RETURN;
  END IF;

  SET LOCAL lock_timeout = '5s';
  SET LOCAL row_security = off; -- đọc bị RLS lọc thì báo lỗi, không sao lưu thiếu
  CREATE SCHEMA IF NOT EXISTS backup_v2;
  REVOKE ALL ON SCHEMA backup_v2 FROM PUBLIC, anon, authenticated;

  FOREACH t IN ARRAY ARRAY['accounts', 'trades', 'playbooks', 'daily_reviews', 'periodic_reviews', 'notifications']
  LOOP
    CONTINUE WHEN to_regclass('public.' || t) IS NULL;
    -- chặn ghi đồng thời giữa lúc sao lưu và lúc xoá
    EXECUTE format('LOCK TABLE public.%I IN SHARE ROW EXCLUSIVE MODE', t);

    IF to_regclass('backup_v2.' || t) IS NULL THEN
      EXECUTE format('CREATE TABLE backup_v2.%I (LIKE public.%I INCLUDING ALL)', t, t);
      EXECUTE format('INSERT INTO backup_v2.%I SELECT * FROM public.%I', t, t);
    END IF;
    EXECUTE format('REVOKE ALL ON backup_v2.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('ALTER TABLE backup_v2.%I ENABLE ROW LEVEL SECURITY', t);

    EXECUTE format('SELECT count(*) FROM public.%I', t) INTO v_src;
    EXECUTE format('SELECT count(*) FROM backup_v2.%I', t) INTO v_bak;
    EXECUTE format('SELECT EXISTS (SELECT * FROM public.%I EXCEPT ALL SELECT * FROM backup_v2.%I)', t, t) INTO v_diff;
    IF v_src <> v_bak OR v_diff THEN
      RAISE EXCEPTION '100 DỪNG: bản sao backup_v2.% khác nguồn (nguồn %, bản sao %). Không xoá gì. Đổi tên bản sao cũ rồi chạy lại.', t, v_src, v_bak;
    END IF;
    RAISE NOTICE '100: % - đã sao lưu % dòng.', t, v_bak;
  END LOOP;

  DELETE FROM public.trades;
  DELETE FROM public.accounts;
  DROP TABLE IF EXISTS public.playbooks;
  DROP TABLE IF EXISTS public.daily_reviews;
  DROP TABLE IF EXISTS public.periodic_reviews;
  DROP TABLE IF EXISTS public.notifications;

  INSERT INTO public.schema_migrations (version, name)
  VALUES ('100', 'v2_drop_removed_features')
  ON CONFLICT (version) DO NOTHING;
END $$;

COMMIT;

-- Kiểm sau khi chạy: mọi dòng "anon_usage/auth_usage/can_select" phải = false, "rls" = true.
SELECT c.relname AS backup_table,
       c.relrowsecurity AS rls,
       has_schema_privilege('anon', 'backup_v2', 'USAGE') AS anon_usage,
       has_schema_privilege('authenticated', 'backup_v2', 'USAGE') AS auth_usage,
       has_table_privilege('anon', c.oid, 'SELECT') OR has_table_privilege('authenticated', c.oid, 'SELECT') AS can_select
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'backup_v2' AND c.relkind = 'r'
ORDER BY 1;
