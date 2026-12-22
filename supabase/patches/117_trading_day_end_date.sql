-- Patch 117 - trading_day_end_date.
--
-- Thay thân public.trading_day (050): reset từ 12:00 trở đi thì nhãn = ngày KẾT THÚC phiên
-- (CME 17:00 CT, Vest 18:00 ET); reset trước 12:00 giữ nguyên ngày bắt đầu. Cách GOM lệnh không đổi,
-- chỉ đổi tên ngày, nên hard_stop_* (so sánh bằng) không đổi quyết định. Khớp src/lib/tradingDay.ts.
-- Idempotent. Đường lui: 117_trading_day_end_date.down.sql (thân 050).

CREATE OR REPLACE FUNCTION public.trading_day(
  p_ts timestamptz,
  p_tz text,
  p_reset_time time DEFAULT '00:00',
  p_reset_tz text DEFAULT NULL
)
RETURNS date
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SET search_path = ''
AS $fn$
DECLARE
  v_candidates text[] := ARRAY[
    CASE WHEN p_reset_tz IS NULL OR btrim(p_reset_tz) = '' THEN NULL ELSE p_reset_tz END,
    CASE WHEN p_tz IS NULL OR btrim(p_tz) = '' THEN NULL ELSE p_tz END
  ];
  v_zone  text;
  v_local timestamp := NULL;
  v_reset time := coalesce(p_reset_time, time '00:00');
BEGIN
  IF p_ts IS NULL THEN
    RETURN NULL;
  END IF;

  FOREACH v_zone IN ARRAY v_candidates LOOP
    IF v_zone IS NOT NULL THEN
      BEGIN
        v_local := p_ts AT TIME ZONE v_zone;
      EXCEPTION WHEN invalid_parameter_value THEN
        v_local := NULL;
      END;
      EXIT WHEN v_local IS NOT NULL;
    END IF;
  END LOOP;

  IF v_local IS NULL THEN
    v_local := p_ts AT TIME ZONE 'UTC';
  END IF;

  -- Reset từ 12:00 trở đi: nhãn = ngày KẾT THÚC phiên (ngày giao dịch của sàn).
  RETURN v_local::date
    - CASE WHEN v_local::time < v_reset THEN 1 ELSE 0 END
    + CASE WHEN v_reset >= time '12:00' THEN 1 ELSE 0 END;
END;
$fn$;

REVOKE ALL ON FUNCTION public.trading_day(timestamptz, text, time, text) FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.trading_day(timestamptz, text, time, text) IS
  'P117: ngày giao dịch theo zone hợp lệ đầu tiên resetTz -> tz -> UTC và giờ reset; reset >= 12:00 đặt tên theo ngày KẾT THÚC phiên, ngược lại ngày bắt đầu; khớp tradingDayKey (client).';

INSERT INTO public.schema_migrations (version, name)
VALUES ('117', 'trading_day_end_date')
ON CONFLICT DO NOTHING;
