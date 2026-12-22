-- Down 117 - trading_day_end_date: khôi phục thân trading_day của patch 050. Không chứa lệnh giao dịch.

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

  IF v_local::time < v_reset THEN
    RETURN v_local::date - 1;
  END IF;
  RETURN v_local::date;
END;
$fn$;

REVOKE ALL ON FUNCTION public.trading_day(timestamptz, text, time, text) FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.trading_day(timestamptz, text, time, text) IS
  'P5: ngày giao dịch (ngày bắt đầu phiên) theo zone hợp lệ đầu tiên resetTz -> tz -> UTC và giờ reset; khớp tradingDayKey (client).';

DELETE FROM public.schema_migrations WHERE version = '117';
