-- Down 113 - account_purchase_cost
-- Gỡ bỏ ràng buộc accounts_purchase_cost_check và cột purchase_cost trên public.accounts.
-- Sau khi chạy file này, chạy tay:
--   delete from public.schema_migrations where version = '113';
-- CẢNH BÁO: xóa dữ liệu chi phí mua/reset tài khoản đã lưu ở cột purchase_cost (các cột khác của accounts không bị ảnh hưởng).

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.accounts DROP CONSTRAINT IF EXISTS accounts_purchase_cost_check;
ALTER TABLE public.accounts DROP COLUMN IF EXISTS purchase_cost;

COMMIT;
