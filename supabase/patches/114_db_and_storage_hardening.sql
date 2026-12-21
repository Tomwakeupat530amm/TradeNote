-- Patch 114 - db_and_storage_hardening (TradeNote v2.2.0)
--
-- Mục đích: củng cố tính toàn vẹn dữ liệu, tối ưu truy vấn phân trang keyset, siết giới hạn
-- Storage bucket và thu hẹp phạm vi role trên RLS policy từ PUBLIC sang authenticated:
--   1. CHECK constraints (idempotent qua pg_constraint):
--        - public.accounts: initial_balance > 0
--        - public.trades: fee >= 0, lot_size > 0, (risk_amount IS NULL OR risk_amount > 0),
--                         result IN ('Win', 'Loss', 'Break Even')
--   2. Indexes:
--        - Thêm idx_trades_account_date_id (account_id, date DESC, id DESC) khớp keyset paging.
--        - Xóa idx_accounts_user dư thừa (idx_accounts_user_created đã phủ user_id).
--        - Giữ nguyên idx_trades_account_date (được tài liệu hóa trong supabase/README.md).
--   3. Xóa FK đơn dư thừa (giữ composite FK mạnh hơn theo (account_id, user_id)):
--        - trades_account_id_fkey (khi trades_account_user_fk tồn tại)
--        - account_payouts_account_id_fkey (khi account_payouts_account_user_fk tồn tại)
--   4. Storage bucket hardening (KHÔNG xóa bất kỳ object nào trong storage.objects):
--        - Giới hạn 5 MB (5242880 bytes) & MIME ảnh hợp lệ cho 'avatars' và 'trade-screenshots'.
--   5. Thu hẹp RLS policy roles từ PUBLIC -> authenticated (giữ nguyên qual / with_check)
--      trên accounts, trades, account_payouts, user_preferences.
--
-- Idempotent. Đường lui: 114_db_and_storage_hardening.down.sql.
-- KHÔNG dùng CONCURRENTLY (chạy trong giao dịch BEGIN/COMMIT với lock_timeout = 5s).
-- Sau khi áp: chạy lại một lần nữa để xác nhận idempotent và kiểm schema_migrations.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- 1. CHECK constraints (idempotent qua pg_constraint)
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'accounts_initial_balance_check'
          AND conrelid = 'public.accounts'::regclass
    ) THEN
        ALTER TABLE public.accounts
            ADD CONSTRAINT accounts_initial_balance_check CHECK (initial_balance > 0);
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'trades_fee_check'
          AND conrelid = 'public.trades'::regclass
    ) THEN
        ALTER TABLE public.trades
            ADD CONSTRAINT trades_fee_check CHECK (fee >= 0);
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'trades_lot_size_check'
          AND conrelid = 'public.trades'::regclass
    ) THEN
        ALTER TABLE public.trades
            ADD CONSTRAINT trades_lot_size_check CHECK (lot_size > 0);
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'trades_risk_amount_check'
          AND conrelid = 'public.trades'::regclass
    ) THEN
        ALTER TABLE public.trades
            ADD CONSTRAINT trades_risk_amount_check CHECK (risk_amount IS NULL OR risk_amount > 0);
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'trades_result_check'
          AND conrelid = 'public.trades'::regclass
    ) THEN
        ALTER TABLE public.trades
            ADD CONSTRAINT trades_result_check CHECK (result IN ('Win', 'Loss', 'Break Even'));
    END IF;
END $$;

-- 2. Indexes: keyset-aligned index + drop redundant idx_accounts_user (keep idx_trades_account_date)
CREATE INDEX IF NOT EXISTS idx_trades_account_date_id
    ON public.trades (account_id, date DESC, id DESC);

DROP INDEX IF EXISTS public.idx_accounts_user;

-- 3. Drop redundant single-column FKs only when composite (account_id, user_id) FKs are present
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'trades_account_user_fk'
          AND conrelid = 'public.trades'::regclass
    ) THEN
        ALTER TABLE public.trades DROP CONSTRAINT IF EXISTS trades_account_id_fkey;
    END IF;

    IF to_regclass('public.account_payouts') IS NOT NULL
       AND EXISTS (
           SELECT 1
           FROM pg_constraint
           WHERE conname = 'account_payouts_account_user_fk'
             AND conrelid = 'public.account_payouts'::regclass
       ) THEN
        ALTER TABLE public.account_payouts DROP CONSTRAINT IF EXISTS account_payouts_account_id_fkey;
    END IF;
END $$;

-- 4. Storage bucket hardening (only updates storage.buckets metadata; never deletes storage.objects)
DO $$
BEGIN
    IF to_regclass('storage.buckets') IS NOT NULL THEN
        UPDATE storage.buckets
        SET file_size_limit = 5242880,
            allowed_mime_types = ARRAY['image/webp', 'image/png', 'image/jpeg', 'image/gif']
        WHERE id IN ('avatars', 'trade-screenshots');
    END IF;
END $$;

-- 5. Tighten RLS policy roles from PUBLIC to authenticated (qual / with_check unchanged)
DO $$
DECLARE
    r record;
BEGIN
    FOR r IN
        SELECT tablename, policyname
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename IN ('accounts', 'trades', 'account_payouts', 'user_preferences')
          AND 'public'::name = ANY(roles)
    LOOP
        EXECUTE format('ALTER POLICY %I ON public.%I TO authenticated', r.policyname, r.tablename);
    END LOOP;
END $$;

INSERT INTO public.schema_migrations (version, name)
VALUES ('114', 'db_and_storage_hardening')
ON CONFLICT (version) DO NOTHING;

COMMIT;

-- Kiểm sau khi chạy:
SELECT version, name FROM public.schema_migrations WHERE version = '114';
