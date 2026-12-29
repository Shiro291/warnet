-- Phase 1-3 Upgrade Migration (applied to dgmltfhweiisxadmvhpm on 2026-12-29)
-- Additive tables, columns, covering FK indexes, RPCs, feature flag defaults, and privilege lockdown.

ALTER TABLE public.pcs
  ADD COLUMN IF NOT EXISTS tv_wifi_rssi integer,
  ADD COLUMN IF NOT EXISTS tv_screen_state text,
  ADD COLUMN IF NOT EXISTS tv_power_mode text;

ALTER TABLE public.pos_sales
  ADD COLUMN IF NOT EXISTS kds_status text NOT NULL DEFAULT 'served';

ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS receipt_photo_url text;

ALTER TABLE public.vouchers
  ADD COLUMN IF NOT EXISTS stackable boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS priority integer NOT NULL DEFAULT 100;

ALTER TABLE public.members
  ADD COLUMN IF NOT EXISTS referral_code text,
  ADD COLUMN IF NOT EXISTS referred_by_member_id bigint REFERENCES public.members(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS referral_rewarded_at timestamptz,
  ADD COLUMN IF NOT EXISTS total_minutes_played integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS streak_days integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_played_date date;

ALTER TABLE public.bookings
  ADD COLUMN IF NOT EXISTS receipt_token text,
  ADD COLUMN IF NOT EXISTS pay_method text DEFAULT 'qris',
  ADD COLUMN IF NOT EXISTS hold_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS member_id bigint REFERENCES public.members(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS public.tv_commands (
  id bigserial PRIMARY KEY,
  pc_id bigint NOT NULL REFERENCES public.pcs(id) ON DELETE CASCADE,
  command text NOT NULL CHECK (command IN ('restart_app','screenshot','force_lock','force_unlock','update_apk','ping','hdmi_switch')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','acked','failed','expired')),
  requested_by text,
  result_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  acked_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_tv_commands_pc_status ON public.tv_commands (pc_id, status, created_at);
ALTER TABLE public.tv_commands ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.unit_tab_items (
  id bigserial PRIMARY KEY,
  pc_id bigint NOT NULL REFERENCES public.pcs(id) ON DELETE CASCADE,
  session_id bigint REFERENCES public.sessions(id) ON DELETE SET NULL,
  product_id bigint REFERENCES public.products(id) ON DELETE SET NULL,
  nama text NOT NULL,
  harga integer NOT NULL CHECK (harga >= 0),
  qty integer NOT NULL CHECK (qty >= 1 AND qty <= 100),
  subtotal integer NOT NULL CHECK (subtotal >= 0),
  modifiers text,
  note text,
  kds_status text NOT NULL DEFAULT 'pending' CHECK (kds_status IN ('pending','preparing','ready','served','cancelled')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','settled','cancelled')),
  pos_sale_id bigint REFERENCES public.pos_sales(id) ON DELETE SET NULL,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_unit_tab_items_pc_status ON public.unit_tab_items (pc_id, status);
CREATE INDEX IF NOT EXISTS idx_unit_tab_items_kds ON public.unit_tab_items (kds_status, created_at) WHERE kds_status NOT IN ('served','cancelled');
CREATE INDEX IF NOT EXISTS idx_unit_tab_items_session_id ON public.unit_tab_items (session_id);
CREATE INDEX IF NOT EXISTS idx_unit_tab_items_product_id ON public.unit_tab_items (product_id);
CREATE INDEX IF NOT EXISTS idx_unit_tab_items_pos_sale_id ON public.unit_tab_items (pos_sale_id);
ALTER TABLE public.unit_tab_items ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pos_sales_kds_status_chk') THEN
    ALTER TABLE public.pos_sales ADD CONSTRAINT pos_sales_kds_status_chk CHECK (kds_status IN ('pending','preparing','ready','served'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_pos_sales_kds_active ON public.pos_sales (kds_status, sold_at) WHERE kds_status <> 'served';

CREATE UNIQUE INDEX IF NOT EXISTS idx_members_referral_code ON public.members (upper(referral_code)) WHERE referral_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_members_referred_by ON public.members (referred_by_member_id) WHERE referred_by_member_id IS NOT NULL;
UPDATE public.members SET referral_code = 'AJAK-' || upper(regexp_replace(kode, '[^A-Za-z0-9]', '', 'g')) || id::text WHERE referral_code IS NULL;

CREATE INDEX IF NOT EXISTS idx_bookings_pc_start ON public.bookings (pc_id, start_at);
CREATE INDEX IF NOT EXISTS idx_bookings_member_id ON public.bookings (member_id) WHERE member_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.happy_hour_rules (
  id bigserial PRIMARY KEY,
  nama text NOT NULL,
  tier_id bigint REFERENCES public.pricing(id) ON DELETE CASCADE,
  days_of_week integer[] NOT NULL DEFAULT '{1,2,3,4,5}'::integer[],
  start_hour integer NOT NULL CHECK (start_hour >= 0 AND start_hour <= 23),
  end_hour integer NOT NULL CHECK (end_hour >= 1 AND end_hour <= 24 AND end_hour > start_hour),
  price_per_hour integer NOT NULL CHECK (price_per_hour >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_happy_hour_tier_id ON public.happy_hour_rules (tier_id);
ALTER TABLE public.happy_hour_rules ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id bigserial PRIMARY KEY,
  user_id bigint REFERENCES public.users(id) ON DELETE CASCADE,
  member_id bigint REFERENCES public.members(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_push_subs_user_id ON public.push_subscriptions (user_id);
CREATE INDEX IF NOT EXISTS idx_push_subs_member_id ON public.push_subscriptions (member_id);
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.error_logs (
  id bigserial PRIMARY KEY,
  source text NOT NULL,
  level text NOT NULL DEFAULT 'error' CHECK (level IN ('warn','error','critical')),
  route text,
  code text,
  message text NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_error_logs_created_at ON public.error_logs (created_at DESC);
ALTER TABLE public.error_logs ENABLE ROW LEVEL SECURITY;

INSERT INTO public.app_settings (key, value_json, updated_at) VALUES
  ('optional_modules', '{"playbox":false,"tournaments":false,"suppliers":false,"tax":false,"assets":false}', now()),
  ('daily_digest_enabled', 'false', now()),
  ('daily_digest_hour_wib', '0', now()),
  ('handover_require_attendance', 'false', now())
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.cleanup_ephemeral_tables()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_idem integer := 0; v_rl integer := 0; v_otp integer := 0; v_err integer := 0; v_cmd integer := 0;
BEGIN
  DELETE FROM public.idempotency_keys WHERE created_at < now() - interval '7 days';
  GET DIAGNOSTICS v_idem = ROW_COUNT;
  DELETE FROM public.rate_limits WHERE window_start < now() - interval '1 day';
  GET DIAGNOSTICS v_rl = ROW_COUNT;
  DELETE FROM public.auth_otps WHERE expires_at < now() - interval '1 day';
  GET DIAGNOSTICS v_otp = ROW_COUNT;
  DELETE FROM public.error_logs WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_err = ROW_COUNT;
  DELETE FROM public.tv_commands WHERE created_at < now() - interval '7 days';
  GET DIAGNOSTICS v_cmd = ROW_COUNT;
  RETURN jsonb_build_object('idempotency_deleted', v_idem, 'rate_limits_deleted', v_rl, 'otps_deleted', v_otp, 'error_logs_deleted', v_err, 'tv_commands_deleted', v_cmd, 'ran_at', now());
END;
$function$;

CREATE OR REPLACE FUNCTION public.settle_unit_tab_atomic(
  p_pc_id bigint, p_pay_method text, p_cashier text, p_shift_id bigint,
  p_receipt_token text, p_member_id bigint DEFAULT NULL, p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pc public.pcs%ROWTYPE;
  v_item record;
  v_pr public.products%ROWTYPE;
  v_total integer := 0;
  v_cnt integer := 0;
  v_sale_id bigint;
  v_pay text := lower(coalesce(p_pay_method, 'tunai'));
  v_items_json jsonb := '[]'::jsonb;
  v_m public.members%ROWTYPE;
BEGIN
  IF v_pay NOT IN ('tunai','qris','transfer','saldo','free') THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'invalid_pay_method', 'detail', 'Metode bayar tab tidak valid.');
  END IF;
  SELECT * INTO v_pc FROM public.pcs WHERE id = p_pc_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'pc_not_found', 'detail', 'Unit tidak ditemukan.'); END IF;
  IF v_pay = 'tunai' AND p_shift_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'shift_required_for_cash', 'detail', 'Buka shift terlebih dahulu sebelum menerima pembayaran tunai.');
  END IF;
  FOR v_item IN SELECT * FROM public.unit_tab_items WHERE pc_id = p_pc_id AND status = 'open' ORDER BY product_id NULLS LAST, id ASC FOR UPDATE LOOP
    IF v_item.product_id IS NOT NULL THEN
      SELECT * INTO v_pr FROM public.products WHERE id = v_item.product_id FOR UPDATE;
      IF FOUND AND v_pr.stok IS NOT NULL AND v_pr.stok < v_item.qty THEN
        RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'stock_insufficient', 'detail', format('Stok %s tidak cukup (sisa %s).', v_pr.nama, v_pr.stok));
      END IF;
    END IF;
    v_total := v_total + v_item.subtotal;
    v_cnt := v_cnt + 1;
    v_items_json := v_items_json || jsonb_build_array(jsonb_build_object('id', v_item.id, 'product_id', v_item.product_id, 'nama', v_item.nama, 'qty', v_item.qty, 'harga', v_item.harga, 'subtotal', v_item.subtotal, 'modifiers', v_item.modifiers, 'note', v_item.note));
  END LOOP;
  IF v_cnt = 0 THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'tab_empty', 'detail', 'Tidak ada tagihan F&B terbuka di unit ini.'); END IF;
  IF v_pay = 'free' THEN v_total := 0; END IF;
  IF v_pay = 'saldo' AND v_total > 0 THEN
    IF p_member_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'member_required', 'detail', 'Pilih member untuk pembayaran saldo.'); END IF;
    SELECT * INTO v_m FROM public.members WHERE id = p_member_id AND is_active = true FOR UPDATE;
    IF NOT FOUND OR v_m.saldo < v_total THEN RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'saldo_insufficient', 'detail', 'Saldo member tidak mencukupi.'); END IF;
    UPDATE public.members SET saldo = saldo - v_total, updated_at = now() WHERE id = v_m.id;
    INSERT INTO public.member_mutasi (member_id, jenis, jumlah, saldo_akhir, keterangan, created_by) VALUES (v_m.id, 'pakai_saldo', -v_total, v_m.saldo - v_total, format('Bayar tab F&B %s', v_pc.name), p_cashier);
  END IF;
  INSERT INTO public.pos_sales (shift_id, pay_method, seat, note, total, cashier, receipt_token, member_id, kds_status)
  VALUES (p_shift_id, v_pay, v_pc.name, COALESCE(p_note, 'Settlement Tab ' || v_pc.name), v_total, p_cashier, p_receipt_token, COALESCE(p_member_id, v_pc.session_member_id), 'served')
  RETURNING id INTO v_sale_id;
  FOR v_item IN SELECT * FROM public.unit_tab_items WHERE pc_id = p_pc_id AND status = 'open' ORDER BY id ASC LOOP
    INSERT INTO public.pos_sale_items (sale_id, product_id, nama, harga, qty, subtotal)
    VALUES (v_sale_id, v_item.product_id, v_item.nama || COALESCE(' [' || NULLIF(v_item.modifiers, '') || ']', ''), v_item.harga, v_item.qty, CASE WHEN v_pay = 'free' THEN 0 ELSE v_item.subtotal END);
    IF v_item.product_id IS NOT NULL THEN
      UPDATE public.products SET stok = stok - v_item.qty WHERE id = v_item.product_id AND stok IS NOT NULL AND stok >= v_item.qty;
    END IF;
  END LOOP;
  UPDATE public.unit_tab_items SET status = 'settled', pos_sale_id = v_sale_id, settled_at = now() WHERE pc_id = p_pc_id AND status = 'open';
  RETURN jsonb_build_object('ok', true, 'sale_id', v_sale_id, 'total', v_total, 'pay_method', v_pay, 'seat', v_pc.name, 'item_count', v_cnt, 'items', v_items_json);
END;
$function$;

CREATE OR REPLACE FUNCTION public.compute_cashier_trust_scores(p_days integer DEFAULT 30)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_since timestamptz := GREATEST(now() - make_interval(days => GREATEST(1, LEAST(365, COALESCE(p_days, 30)))), '2026-12-26T00:00:00+07:00'::timestamptz);
  v_res jsonb;
BEGIN
  WITH staff AS (
    SELECT id, username, full_name, role FROM public.users WHERE role IN ('cashier','supervisor') AND is_active = true
  ),
  sig_void AS (
    SELECT cashier AS uname, count(*)::int AS cnt FROM public.transactions WHERE is_void = true AND sold_at >= v_since GROUP BY cashier
  ),
  sig_free AS (
    SELECT cashier AS uname, count(*)::int AS cnt FROM public.transactions
    WHERE is_void = false AND lower(pay_method) = 'free' AND kind <> 'bonus'
      AND sold_at >= GREATEST(v_since, '2026-12-29T08:00:00+00:00'::timestamptz)
      AND lower(COALESCE(note, '')) NOT LIKE '%promo%'
      AND lower(COALESCE(note, '')) NOT LIKE '%bonus%'
      AND lower(COALESCE(note, '')) NOT LIKE '%gratis%'
    GROUP BY cashier
  ),
  sig_shift AS (
    SELECT u.username AS uname,
      count(*) FILTER (WHERE COALESCE(s.selisih, 0) <> 0)::int AS selisih_cnt,
      count(*) FILTER (WHERE COALESCE(s.selisih, 0) < -5000)::int AS short_cnt,
      count(*) FILTER (WHERE COALESCE(s.kas_awal, 0) = 0 AND s.status = 'tutup')::int AS zero_float_cnt,
      count(*) FILTER (WHERE s.status = 'tutup' AND s.kas_fisik IS NULL)::int AS uncounted_cnt
    FROM public.shifts s JOIN public.users u ON u.id = s.opened_by WHERE s.opened_at >= v_since GROUP BY u.username
  ),
  sig_geo AS (
    SELECT actor AS uname, count(*)::int AS cnt FROM public.audit_logs WHERE action = 'attendance_rejected_geofence' AND created_at >= v_since GROUP BY actor
  ),
  scored AS (
    SELECT st.id, st.username, st.full_name, st.role,
      COALESCE(v.cnt, 0) AS void_cnt, COALESCE(f.cnt, 0) AS manual_free_cnt,
      COALESCE(sh.selisih_cnt, 0) AS selisih_cnt, COALESCE(sh.short_cnt, 0) AS short_cnt,
      COALESCE(sh.zero_float_cnt, 0) AS zero_float_cnt, COALESCE(sh.uncounted_cnt, 0) AS uncounted_cnt,
      COALESCE(g.cnt, 0) AS outside_geofence_cnt,
      (COALESCE(v.cnt, 0) * 10 + COALESCE(f.cnt, 0) * 5 + COALESCE(sh.selisih_cnt, 0) * 8 + COALESCE(sh.short_cnt, 0) * 15 + COALESCE(sh.zero_float_cnt, 0) * 2 + COALESCE(sh.uncounted_cnt, 0) * 6 + COALESCE(g.cnt, 0) * 6) AS penalty
    FROM staff st
    LEFT JOIN sig_void v ON v.uname = st.username
    LEFT JOIN sig_free f ON f.uname = st.username
    LEFT JOIN sig_shift sh ON sh.uname = st.username
    LEFT JOIN sig_geo g ON g.uname = st.username
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'user_id', id, 'username', username, 'full_name', full_name, 'role', role,
    'trust_score', GREATEST(0, 100 - penalty),
    'level', CASE WHEN penalty >= 35 THEN 'high_risk' WHEN penalty >= 15 THEN 'watch' ELSE 'healthy' END,
    'signals', jsonb_build_object('void_cnt', void_cnt, 'manual_free_cnt', manual_free_cnt, 'selisih_cnt', selisih_cnt, 'short_cnt', short_cnt, 'zero_float_cnt', zero_float_cnt, 'uncounted_cnt', uncounted_cnt, 'outside_geofence_cnt', outside_geofence_cnt)
  ) ORDER BY GREATEST(0, 100 - penalty) ASC, username ASC), '[]'::jsonb)
  INTO v_res FROM scored;
  RETURN v_res;
END;
$function$;

REVOKE ALL ON FUNCTION public.cleanup_ephemeral_tables() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_ephemeral_tables() TO service_role;
REVOKE ALL ON FUNCTION public.settle_unit_tab_atomic(bigint, text, text, bigint, text, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_unit_tab_atomic(bigint, text, text, bigint, text, bigint, text) TO service_role;
REVOKE ALL ON FUNCTION public.compute_cashier_trust_scores(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compute_cashier_trust_scores(integer) TO service_role;
