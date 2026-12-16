-- Patch 112 - trade_external_id (Batch 3): optional external_id column + partial unique index on public.trades.
--
-- Mục đích: chống trùng lặp khi import lịch sử lệnh CSV đa sàn (Vest, TopstepX, Tradovate, Rithmic, MT5, Generic).
--   - external_id text NULLABLE (lệnh nhập tay hoặc lệnh cũ giữ NULL).
--   - Unique partial index theo (user_id, account_id, external_id) WHERE external_id IS NOT NULL
--     để re-import cùng 1 file CSV vào cùng account không nhân đôi lệnh, trong khi vẫn cho phép
--     import lệnh có cùng external_id sang account khác và giữ nhiều lệnh nhập tay external_id IS NULL.
--
-- Idempotent. Đường lui: 112_trade_external_id.down.sql.
-- Sau khi áp: chạy lại một lần nữa để xác nhận idempotent và kiểm schema_migrations.

BEGIN;

ALTER TABLE public.trades ADD COLUMN IF NOT EXISTS external_id text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_trades_account_external_id
    ON public.trades (user_id, account_id, external_id)
    WHERE external_id IS NOT NULL;

INSERT INTO public.schema_migrations (version, name)
VALUES ('112', 'trade_external_id')
ON CONFLICT (version) DO NOTHING;

COMMIT;

-- Kiểm sau khi chạy:
SELECT version, name FROM public.schema_migrations WHERE version = '112';
