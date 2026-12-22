-- Down 116 - telegram_links
-- Gỡ bỏ bảng liên kết Telegram. Sau khi chạy file này, chạy tay:
--   delete from public.schema_migrations where version = '116';
-- Mất: liên kết chat và lịch sử cảnh báo đã gửi. Lệnh đã ghi từ bot vẫn còn trong trades.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP TABLE IF EXISTS public.telegram_links;

COMMIT;
