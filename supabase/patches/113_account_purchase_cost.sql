-- Patch 113 - account_purchase_cost: optional prop-firm purchase/reset cost column on public.accounts.
--
-- Mục đích: lưu tổng chi phí mua/reset tài khoản quỹ (USD, >= 0, mặc định 0) để tính
-- Real Prop-Firm Cashflow = Total Payouts Received - Account Purchase/Reset Costs
-- trên toàn bộ danh mục tài khoản (bao gồm cả tài khoản đã cháy/không còn dùng).
--   - purchase_cost NUMERIC(12, 2) NOT NULL DEFAULT 0.
--   - Ràng buộc accounts_purchase_cost_check CHECK (purchase_cost >= 0) tạo idempotent.
--   - Không ảnh hưởng RLS hay trigger 052/053 (trigger 053 chỉ kiểm rules và initial_balance).
--
-- Idempotent. Đường lui: 113_account_purchase_cost.down.sql.
-- Sau khi áp: chạy lại một lần nữa để xác nhận idempotent và kiểm schema_migrations.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.accounts
    ADD COLUMN IF NOT EXISTS purchase_cost NUMERIC(12, 2) NOT NULL DEFAULT 0;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'accounts_purchase_cost_check'
          AND conrelid = 'public.accounts'::regclass
    ) THEN
        ALTER TABLE public.accounts
            ADD CONSTRAINT accounts_purchase_cost_check CHECK (purchase_cost >= 0);
    END IF;
END $$;

INSERT INTO public.schema_migrations (version, name)
VALUES ('113', 'account_purchase_cost')
ON CONFLICT (version) DO NOTHING;

COMMIT;

-- Kiểm sau khi chạy:
SELECT version, name FROM public.schema_migrations WHERE version = '113';
