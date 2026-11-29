-- Probe 100 (CHỈ ĐỌC): những gì patch 100 sẽ xoá. Chạy TRƯỚC patch 100. MỘT câu lệnh vì SQL Editor chỉ
-- hiện kết quả câu cuối. Nếu một bảng đã không còn, bỏ dòng của bảng đó rồi chạy lại.
--   "rows"    : số dòng từng người theo bảng.
--   "storage" : số ảnh trong bucket (SQL KHÔNG sao lưu được ảnh).
--   "fk"      : khoá ngoại trỏ vào 6 bảng. Chỉ được thấy trades -> accounts; thấy bảng khác thì DỪNG, báo lại.
--   "trigger" : trigger trên 6 bảng. Chỉ được thấy trg_hard_stop, trg_hard_stop_config_accounts; khác thì DỪNG.
WITH r AS (
  SELECT user_id, 'trades' AS tbl FROM public.trades
  UNION ALL SELECT user_id, 'accounts' FROM public.accounts
  UNION ALL SELECT user_id, 'playbooks' FROM public.playbooks
  UNION ALL SELECT user_id, 'daily_reviews' FROM public.daily_reviews
  UNION ALL SELECT user_id, 'periodic_reviews' FROM public.periodic_reviews
  UNION ALL SELECT user_id, 'notifications' FROM public.notifications
), six AS (
  SELECT c.oid, c.relname
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname IN ('trades', 'accounts', 'playbooks', 'daily_reviews', 'periodic_reviews', 'notifications')
)
SELECT 'rows' AS kind, u.email AS who, r.tbl AS item, count(*) AS n
FROM r JOIN auth.users u ON u.id = r.user_id
GROUP BY u.email, r.tbl
UNION ALL
SELECT 'storage', 'trade-screenshots',
       CASE WHEN name LIKE '%playbook\_%' THEN 'ảnh playbook' ELSE 'ảnh khác' END, count(*)
FROM storage.objects WHERE bucket_id = 'trade-screenshots'
GROUP BY 3
UNION ALL
SELECT 'fk', k.conrelid::regclass::text || ' -> ' || six.relname, k.conname::text, NULL
FROM pg_constraint k JOIN six ON six.oid = k.confrelid
WHERE k.contype = 'f'
UNION ALL
SELECT 'trigger', six.relname::text, t.tgname::text, NULL
FROM pg_trigger t JOIN six ON six.oid = t.tgrelid
WHERE NOT t.tgisinternal
ORDER BY 1, 2, 3;
