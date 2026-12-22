-- Patch 115 - hard_stop_allow_insert.
-- Chỉ thay hàm thuần public.hard_stop_decide (052), cùng chữ ký:
--   INSERT luôn được phép (nhật ký phải ghi đủ lệnh đã đánh); UPDATE/DELETE ngày khóa giữ nguyên.
--   status 'locked' là khóa dính (đáy tổng lũy kế trong ngày); lossToday vẫn là lỗ ròng hiện tại.
-- hard_stop_evaluate, trg_hard_stop (052) và config lock (053) nhận theo qua hàm này. Không tạo lại trigger.
-- Cần 052. Chạy lại được. Patch KHÔNG chứa lệnh giao dịch. Lùi: 115_hard_stop_allow_insert.down.sql.
-- CHÚ Ý: chạy lại 052 sẽ ghi đè hàm này -> phải chạy lại 115.

CREATE OR REPLACE FUNCTION public.hard_stop_decide(
  p_account jsonb,
  p_trades jsonb,
  p_tz text,
  p_op text,
  p_old jsonb,
  p_new jsonb,
  p_now timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SET search_path = ''
AS $fn$
DECLARE
  c_allowed   CONSTANT text[] := ARRAY['notes', 'setup', 'confluences', 'emotion', 'mistake', 'checklist_results', 'screenshot_url', 'screenshot_path', 'risk_is_estimated'];
  v_rules     jsonb;
  v_acc_id    text := p_account->>'id';
  v_enforced  boolean;
  v_max       numeric;
  v_ib        numeric;
  v_limit_x100 numeric;
  v_limit     numeric;
  v_threshold numeric := 80;
  v_reset     time := time '00:00';
  v_reset_raw text;
  v_reset_tz  text;
  v_now       timestamptz := coalesce(p_now, now());
  v_day       date;
  v_trade     jsonb;
  v_ts        timestamptz;
  v_pnl       numeric;
  v_net       numeric := 0;
  v_times     timestamptz[] := '{}';
  v_pnls      numeric[] := '{}';
  v_worst     numeric;
  v_loss      numeric;
  v_status    text;
  v_op        text := upper(coalesce(p_op, ''));
  v_old_key   date;
  v_new_key   date;
  v_allowed   boolean := true;
BEGIN
  v_rules := CASE WHEN jsonb_typeof(p_account->'rules') = 'object' THEN p_account->'rules' ELSE '{}'::jsonb END;
  v_enforced := coalesce(v_rules->'enableHardStop' = 'true'::jsonb, false);

  IF coalesce(CASE WHEN jsonb_typeof(v_rules->'maxDailyLoss') = 'number' THEN (v_rules->>'maxDailyLoss')::numeric > 0 END, false) THEN
    v_max := (v_rules->>'maxDailyLoss')::numeric;
  END IF;
  IF jsonb_typeof(p_account->'initial_balance') = 'number' THEN
    v_ib := (p_account->>'initial_balance')::numeric;
  END IF;
  IF v_max IS NOT NULL THEN
    IF v_rules->>'maxDailyLossType' = '%' THEN
      IF v_ib IS NOT NULL THEN
        v_limit_x100 := v_ib * v_max;
      END IF;
    ELSE
      v_limit_x100 := v_max * 100;
    END IF;
  END IF;
  -- limit không dương (vd. '%' với initial_balance <= 0) = chưa cấu hình = status 'off' (khớp client).
  IF v_limit_x100 IS NOT NULL AND v_limit_x100 <= 0 THEN
    v_limit_x100 := NULL;
  END IF;
  IF v_limit_x100 IS NOT NULL THEN
    v_limit := trim_scale(v_limit_x100 / 100);
  END IF;

  IF coalesce(CASE WHEN jsonb_typeof(v_rules->'dailyLossAlertThreshold') = 'number'
                   THEN (v_rules->>'dailyLossAlertThreshold')::numeric > 0 END, false) THEN
    v_threshold := (v_rules->>'dailyLossAlertThreshold')::numeric;
  END IF;

  IF jsonb_typeof(v_rules->'resetTime') = 'string' THEN
    v_reset_raw := btrim(v_rules->>'resetTime');
    IF v_reset_raw ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
      v_reset := v_reset_raw::time;
    END IF;
  END IF;
  IF jsonb_typeof(v_rules->'resetTz') = 'string' AND btrim(v_rules->>'resetTz') <> '' THEN
    v_reset_tz := v_rules->>'resetTz';
  END IF;

  v_day := public.trading_day(v_now, p_tz, v_reset, v_reset_tz);

  FOR v_trade IN
    SELECT e.value
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_trades) = 'array' THEN p_trades ELSE '[]'::jsonb END) AS e(value)
  LOOP
    CONTINUE WHEN v_trade->>'account_id' IS DISTINCT FROM v_acc_id;
    BEGIN
      v_ts := (v_trade->>'date')::timestamptz;
    EXCEPTION WHEN OTHERS THEN
      v_ts := NULL;
    END;
    CONTINUE WHEN v_ts IS NULL;
    v_pnl := 0;
    IF jsonb_typeof(v_trade->'pnl') = 'number' THEN
      v_pnl := (v_trade->>'pnl')::numeric;
    ELSIF jsonb_typeof(v_trade->'pnl') = 'string' THEN
      BEGIN
        v_pnl := (v_trade->>'pnl')::numeric;
      EXCEPTION WHEN OTHERS THEN
        v_pnl := 0;
      END;
    END IF;
    IF public.trading_day(v_ts, p_tz, v_reset, v_reset_tz) = v_day THEN
      v_net := v_net + coalesce(v_pnl, 0);
      -- mili giây như client (Date.parse)
      v_times := v_times || date_trunc('milliseconds', v_ts);
      v_pnls := v_pnls || coalesce(v_pnl, 0);
    END IF;
  END LOOP;

  v_loss := greatest(0, -v_net);
  -- khóa dính: đáy của tổng lũy kế theo thời gian; lệnh cùng timestamp được cộng trước khi so.
  SELECT greatest(0, -coalesce(min(r.running), 0))
  INTO v_worst
  FROM (
    SELECT sum(g.pnl) OVER (ORDER BY g.ts) AS running
    FROM (SELECT u.ts, sum(u.pnl) AS pnl FROM unnest(v_times, v_pnls) AS u(ts, pnl) GROUP BY u.ts) g
  ) r;

  IF NOT v_enforced OR v_limit_x100 IS NULL THEN
    v_status := 'off';
  ELSIF v_worst * 100 >= v_limit_x100 THEN
    v_status := 'locked';
  ELSIF v_loss * 100 * 100 >= v_threshold * v_limit_x100 THEN
    v_status := 'warn';
  ELSE
    v_status := 'ok';
  END IF;

  IF v_status = 'locked' AND v_op IN ('UPDATE', 'DELETE') THEN
    IF p_old IS NOT NULL AND p_old ? 'date' THEN
      BEGIN
        v_old_key := public.trading_day((p_old->>'date')::timestamptz, p_tz, v_reset, v_reset_tz);
      EXCEPTION WHEN OTHERS THEN
        v_old_key := NULL;
      END;
    END IF;
    IF p_new IS NOT NULL AND p_new ? 'date' THEN
      BEGIN
        v_new_key := public.trading_day((p_new->>'date')::timestamptz, p_tz, v_reset, v_reset_tz);
      EXCEPTION WHEN OTHERS THEN
        v_new_key := NULL;
      END;
    END IF;

    IF v_op = 'DELETE' THEN
      v_allowed := v_old_key IS DISTINCT FROM v_day;
    ELSE
      v_new_key := coalesce(v_new_key, v_old_key);
      IF v_old_key = v_day OR v_new_key = v_day THEN
        v_allowed := (coalesce(p_new, '{}'::jsonb) - c_allowed) IS NOT DISTINCT FROM (coalesce(p_old, '{}'::jsonb) - c_allowed);
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'allowed', v_allowed,
    'code', CASE WHEN v_allowed THEN NULL ELSE 'HARD_STOP' END,
    'status', v_status,
    'dayKey', to_char(v_day, 'YYYY-MM-DD'),
    'lossToday', v_loss,
    'limit', v_limit
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.hard_stop_decide(jsonb, jsonb, text, text, jsonb, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;

INSERT INTO public.schema_migrations (version, name)
VALUES ('115', 'hard_stop_allow_insert')
ON CONFLICT DO NOTHING;
