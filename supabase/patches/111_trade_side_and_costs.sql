-- Patch 111 - trade_side_and_costs (Batch 2): optional Long/Short side and Gross PnL / Fee / Funding columns on public.trades.
--
-- Mục đích: hỗ trợ ghi chiều lệnh (Long/Short) và bóc tách Gross PnL / Fee / Funding cho đa thị trường
-- (Crypto/Index -PERP, Futures CME, Forex/CFD) trong khi giữ nguyên `trades.pnl` là Net PnL để
-- propRisk, hardStop và trigger 052_hard_stop_trigger.sql hoạt động đồng nhất không đổi.
--   - side text NULLABLE + CHECK (side IS NULL OR side IN ('Long', 'Short')) (lệnh cũ giữ NULL).
--   - gross_pnl numeric NULLABLE (NULL = nhập thẳng Net PnL như cũ).
--   - fee numeric NOT NULL DEFAULT 0 (phí giao dịch >= 0).
--   - funding numeric NOT NULL DEFAULT 0 (funding/swap, nhận cả + và -).
--
-- Idempotent. Đường lui: 111_trade_side_and_costs.down.sql.
-- Sau khi áp: chạy lại một lần nữa để xác nhận idempotent và kiểm schema_migrations.

BEGIN;

ALTER TABLE public.trades ADD COLUMN IF NOT EXISTS side text;
ALTER TABLE public.trades ADD COLUMN IF NOT EXISTS gross_pnl numeric;
ALTER TABLE public.trades ADD COLUMN IF NOT EXISTS fee numeric NOT NULL DEFAULT 0;
ALTER TABLE public.trades ADD COLUMN IF NOT EXISTS funding numeric NOT NULL DEFAULT 0;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'trades_side_check'
          AND conrelid = 'public.trades'::regclass
    ) THEN
        ALTER TABLE public.trades
            ADD CONSTRAINT trades_side_check CHECK (side IS NULL OR side IN ('Long', 'Short'));
    END IF;
END $$;

INSERT INTO public.schema_migrations (version, name)
VALUES ('111', 'trade_side_and_costs')
ON CONFLICT (version) DO NOTHING;

COMMIT;

-- Kiểm sau khi chạy:
SELECT version, name FROM public.schema_migrations WHERE version = '111';
