-- Down 111 - trade_side_and_costs
-- Gỡ bỏ cột side, gross_pnl, fee, funding và ràng buộc trades_side_check trên public.trades.
-- Sau khi chạy file này, chạy tay:
--   delete from public.schema_migrations where version = '111';
-- CẢNH BÁO: xóa dữ liệu đã lưu ở 4 cột side, gross_pnl, fee, funding (trades.pnl không bị ảnh hưởng).

BEGIN;

ALTER TABLE public.trades DROP CONSTRAINT IF EXISTS trades_side_check;
ALTER TABLE public.trades DROP COLUMN IF EXISTS funding;
ALTER TABLE public.trades DROP COLUMN IF EXISTS fee;
ALTER TABLE public.trades DROP COLUMN IF EXISTS gross_pnl;
ALTER TABLE public.trades DROP COLUMN IF EXISTS side;

COMMIT;
