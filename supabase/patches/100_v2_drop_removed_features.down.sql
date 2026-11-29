-- Down 100 - v2_drop_removed_features
-- DESTRUCTIVE-OK: chỉ xoá dòng ghi nhận '100' trong schema_migrations; không xoá dữ liệu người dùng.
-- Tạo lại 4 bảng từ cấu trúc bản sao (đúng cột thật lúc sao lưu), gắn lại FK, RLS, policy, quyền; khôi phục
-- theo thứ tự FK: accounts -> trades -> phần còn lại. Dòng đã có (cùng khoá) được giữ nguyên.
-- Chỉ đúng khi chưa có patch nào sau 100 đổi cột của accounts/trades. Số dòng khôi phục in ra bằng NOTICE.
-- Dòng của user đã bị xoá khỏi auth.users bị bỏ qua. Schema backup_v2 KHÔNG bị xoá. Ảnh Storage không khôi phục được.
-- Chạy bằng role postgres trong SQL Editor (trigger Hard Stop bỏ qua khi auth.uid() NULL).

BEGIN;

DO $$
DECLARE
  t text;
  v_bak bigint;
  v_now bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '100') THEN
    RAISE NOTICE '100 chưa áp: không làm gì.';
    RETURN;
  END IF;
  IF to_regclass('backup_v2.accounts') IS NULL OR to_regclass('backup_v2.trades') IS NULL THEN
    RAISE EXCEPTION 'Down 100 DỪNG: thiếu bản sao backup_v2.accounts / backup_v2.trades.';
  END IF;

  INSERT INTO public.accounts
  SELECT b.* FROM backup_v2.accounts b
  WHERE EXISTS (SELECT 1 FROM auth.users u WHERE u.id = b.user_id)
  ON CONFLICT DO NOTHING;

  INSERT INTO public.trades
  SELECT b.* FROM backup_v2.trades b
  WHERE EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = b.account_id AND a.user_id = b.user_id)
  ON CONFLICT DO NOTHING;

  FOREACH t IN ARRAY ARRAY['playbooks', 'daily_reviews', 'periodic_reviews', 'notifications']
  LOOP
    CONTINUE WHEN to_regclass('backup_v2.' || t) IS NULL;
    IF to_regclass('public.' || t) IS NULL THEN
      EXECUTE format('CREATE TABLE public.%I (LIKE backup_v2.%I INCLUDING ALL)', t, t);
      EXECUTE format('ALTER TABLE public.%I ADD FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE', t);
    END IF;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);

    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Users can view their own ' || replace(t, '_', ' '), t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (auth.uid() = user_id)',
                   'Users can view their own ' || replace(t, '_', ' '), t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Users can insert their own ' || replace(t, '_', ' '), t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT WITH CHECK (auth.uid() = user_id)',
                   'Users can insert their own ' || replace(t, '_', ' '), t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Users can update their own ' || replace(t, '_', ' '), t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id)',
                   'Users can update their own ' || replace(t, '_', ' '), t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Users can delete their own ' || replace(t, '_', ' '), t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE USING (auth.uid() = user_id)',
                   'Users can delete their own ' || replace(t, '_', ' '), t);

    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated, service_role', t);

    EXECUTE format('INSERT INTO public.%I SELECT b.* FROM backup_v2.%I b '
                   'WHERE EXISTS (SELECT 1 FROM auth.users u WHERE u.id = b.user_id) ON CONFLICT DO NOTHING', t, t);
  END LOOP;

  FOREACH t IN ARRAY ARRAY['accounts', 'trades', 'playbooks', 'daily_reviews', 'periodic_reviews', 'notifications']
  LOOP
    CONTINUE WHEN to_regclass('backup_v2.' || t) IS NULL;
    EXECUTE format('SELECT count(*) FROM backup_v2.%I', t) INTO v_bak;
    EXECUTE format('SELECT count(*) FROM (SELECT id FROM backup_v2.%I INTERSECT SELECT id FROM public.%I) x', t, t) INTO v_now;
    RAISE NOTICE 'down 100: % - khôi phục %/% dòng.', t, v_now, v_bak;
  END LOOP;

  DELETE FROM public.schema_migrations WHERE version = '100';
END $$;

COMMIT;
