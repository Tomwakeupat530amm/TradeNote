-- Down 114 - db_and_storage_hardening
-- Lùi patch 114: trả role RLS policy về PUBLIC, gỡ giới hạn bucket, khôi phục FK đơn & index cũ,
-- và gỡ 5 ràng buộc CHECK trên public.accounts / public.trades.
-- KHÔNG xóa dữ liệu hay object nào trong storage.objects.
-- Sau khi chạy file này, chạy tay:
--   delete from public.schema_migrations where version = '114';

BEGIN;

SET LOCAL lock_timeout = '5s';

-- 5. Revert RLS policy roles from authenticated back to PUBLIC
DO $$
DECLARE
    r record;
BEGIN
    FOR r IN
        SELECT tablename, policyname
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename IN ('accounts', 'trades', 'account_payouts', 'user_preferences')
          AND 'authenticated'::name = ANY(roles)
    LOOP
        EXECUTE format('ALTER POLICY %I ON public.%I TO PUBLIC', r.policyname, r.tablename);
    END LOOP;
END $$;

-- 4. Revert storage bucket upload limits & MIME restrictions
DO $$
BEGIN
    IF to_regclass('storage.buckets') IS NOT NULL THEN
        UPDATE storage.buckets
        SET file_size_limit = NULL,
            allowed_mime_types = NULL
        WHERE id IN ('avatars', 'trade-screenshots');
    END IF;
END $$;

-- 3. Restore single-column FKs if absent
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'trades_account_id_fkey'
          AND conrelid = 'public.trades'::regclass
    ) THEN
        ALTER TABLE public.trades
            ADD CONSTRAINT trades_account_id_fkey
            FOREIGN KEY (account_id) REFERENCES public.accounts (id) ON DELETE CASCADE;
    END IF;

    IF to_regclass('public.account_payouts') IS NOT NULL
       AND NOT EXISTS (
           SELECT 1
           FROM pg_constraint
           WHERE conname = 'account_payouts_account_id_fkey'
             AND conrelid = 'public.account_payouts'::regclass
       ) THEN
        ALTER TABLE public.account_payouts
            ADD CONSTRAINT account_payouts_account_id_fkey
            FOREIGN KEY (account_id) REFERENCES public.accounts (id) ON DELETE CASCADE;
    END IF;
END $$;

-- 2. Revert indexes
CREATE INDEX IF NOT EXISTS idx_accounts_user ON public.accounts (user_id);
DROP INDEX IF EXISTS public.idx_trades_account_date_id;

-- 1. Drop CHECK constraints
ALTER TABLE public.trades DROP CONSTRAINT IF EXISTS trades_result_check;
ALTER TABLE public.trades DROP CONSTRAINT IF EXISTS trades_risk_amount_check;
ALTER TABLE public.trades DROP CONSTRAINT IF EXISTS trades_lot_size_check;
ALTER TABLE public.trades DROP CONSTRAINT IF EXISTS trades_fee_check;
ALTER TABLE public.accounts DROP CONSTRAINT IF EXISTS accounts_initial_balance_check;

COMMIT;
