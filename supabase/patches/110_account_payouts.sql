-- Patch 110 - account_payouts (Batch 1): dedicated SQL ledger for account payouts/withdrawals.
--
-- Mục đích: tách lịch sử rút tiền (payout) khỏi trades.pnl để không làm méo Win Rate, Avg R,
-- Profit Factor nhưng vẫn tính đúng currentBalance, bufferRemaining, HWM (chronological) và
-- consistencyResetOnPayout cho các quỹ (Vest, Topstep, Bulenox, Apex, FTMO, FundedNext, FundingPips).
--   - Bảng public.account_payouts với composite FK (account_id, user_id) -> public.accounts(id, user_id)
--     ON DELETE CASCADE (khớp quy ước patch 010: không thể trỏ payout sang account của user khác).
--   - Index (account_id, date DESC) cho truy vấn theo tài khoản.
--   - RLS bật + 4 policies auth.uid() = user_id (đầy đủ WITH CHECK cho INSERT/UPDATE).
--   - REVOKE ALL FROM anon; GRANT CRUD cho authenticated/service_role (thu hồi TRUNCATE/TRIGGER/REFERENCES).
--
-- Idempotent. Đường lui: 110_account_payouts.down.sql.
-- Sau khi áp: chạy lại một lần nữa để xác nhận idempotent và kiểm schema_migrations.

BEGIN;

CREATE TABLE IF NOT EXISTS public.account_payouts (
    id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    account_id uuid        NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
    amount     numeric     NOT NULL CHECK (amount > 0),
    date       timestamptz NOT NULL DEFAULT now(),
    note       text,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT account_payouts_account_user_fk FOREIGN KEY (account_id, user_id)
        REFERENCES public.accounts (id, user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_account_payouts_account_date
    ON public.account_payouts (account_id, date DESC);

ALTER TABLE public.account_payouts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own account payouts" ON public.account_payouts;
CREATE POLICY "Users can view their own account payouts" ON public.account_payouts
    FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert their own account payouts" ON public.account_payouts;
CREATE POLICY "Users can insert their own account payouts" ON public.account_payouts
    FOR INSERT WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update their own account payouts" ON public.account_payouts;
CREATE POLICY "Users can update their own account payouts" ON public.account_payouts
    FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete their own account payouts" ON public.account_payouts;
CREATE POLICY "Users can delete their own account payouts" ON public.account_payouts
    FOR DELETE USING (auth.uid() = user_id);

REVOKE ALL ON public.account_payouts FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.account_payouts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.account_payouts TO service_role;
REVOKE TRUNCATE, TRIGGER, REFERENCES ON public.account_payouts FROM authenticated;

INSERT INTO public.schema_migrations (version, name)
VALUES ('110', 'account_payouts')
ON CONFLICT (version) DO NOTHING;

COMMIT;

-- Kiểm sau khi chạy:
SELECT version, name FROM public.schema_migrations WHERE version = '110';
