-- Down 110 - account_payouts
-- Gỡ bỏ bảng sổ rút tiền public.account_payouts.
-- Sau khi chạy file này, chạy tay:
--   delete from public.schema_migrations where version = '110';
-- CẢNH BÁO: xóa toàn bộ dữ liệu trong public.account_payouts. Backup trước nếu đã ghi payout thật.

BEGIN;

DROP TABLE IF EXISTS public.account_payouts;

COMMIT;
