-- Down 112 - trade_external_id
-- Gỡ bỏ unique partial index idx_trades_account_external_id và cột external_id trên public.trades.
-- Sau khi chạy file này, chạy tay:
--   delete from public.schema_migrations where version = '112';
-- CẢNH BÁO: xóa dữ liệu external_id đã lưu (không ảnh hưởng tới các lệnh giao dịch hiện có).

BEGIN;

DROP INDEX IF EXISTS public.idx_trades_account_external_id;
ALTER TABLE public.trades DROP COLUMN IF EXISTS external_id;

COMMIT;
