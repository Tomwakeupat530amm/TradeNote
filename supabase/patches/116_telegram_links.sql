-- Patch 116 - telegram_links: liên kết chat Telegram với tài khoản người dùng (bot ghi lệnh + cảnh báo).
--
--   - Một dòng mỗi user. Chỉ server (service_role) ghi; authenticated chỉ SELECT vài cột của dòng mình.
--   - Mã kết nối chỉ lưu dạng sha256 (code_hash), sống 10 phút, dùng một lần.
--   - Composite FK (account_id, user_id) -> accounts(id, user_id); xoá account chỉ NULL cột account_id.
--   - locale: ngôn ngữ app lúc bấm kết nối, dùng cho tin nhắn bot (mặc định vi).
--
-- Cần PostgreSQL 15+ (ON DELETE SET NULL theo cột). Idempotent. Đường lui: 116_telegram_links.down.sql.
-- Sau khi áp: chạy lại một lần nữa để xác nhận idempotent và kiểm schema_migrations.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.telegram_links (
    user_id         uuid        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    chat_id         bigint      UNIQUE,
    code_hash       text,
    code_expires_at timestamptz,
    account_id      uuid,
    alert_keys      jsonb       NOT NULL DEFAULT '{}'::jsonb,
    linked_at       timestamptz,
    locale          text        NOT NULL DEFAULT 'vi',
    CONSTRAINT telegram_links_account_user_fk FOREIGN KEY (account_id, user_id)
        REFERENCES public.accounts (id, user_id) ON DELETE SET NULL (account_id)
);

ALTER TABLE public.telegram_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own telegram link" ON public.telegram_links;
CREATE POLICY "Users can view their own telegram link" ON public.telegram_links
    FOR SELECT TO authenticated USING (auth.uid() = user_id);

REVOKE ALL ON public.telegram_links FROM anon, authenticated;
GRANT SELECT (user_id, account_id, linked_at) ON public.telegram_links TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.telegram_links TO service_role;

INSERT INTO public.schema_migrations (version, name)
VALUES ('116', 'telegram_links')
ON CONFLICT (version) DO NOTHING;

COMMIT;

-- Kiểm sau khi chạy:
SELECT version, name FROM public.schema_migrations WHERE version = '116';
