-- Phase 0: Security, DB Hygiene, Scheduled Cleanup, and saved_credit_rp Anti Cross-Tier Arbitrage
-- Applied to dgmltfhweiisxadmvhpm on 2026-12-29

-- 1. Covering FK indexes (also created during Phase 0 prep)
CREATE INDEX IF NOT EXISTS idx_attendances_employee_id ON public.attendances (employee_id);
CREATE INDEX IF NOT EXISTS idx_kasbons_employee_id ON public.kasbons (employee_id);
CREATE INDEX IF NOT EXISTS idx_payrolls_employee_id ON public.payrolls (employee_id);
CREATE INDEX IF NOT EXISTS idx_playbox_rentals_playbox_id ON public.playbox_rentals (playbox_id);
CREATE INDEX IF NOT EXISTS idx_purchases_product_id ON public.purchases (product_id);
CREATE INDEX IF NOT EXISTS idx_purchases_supplier_id ON public.purchases (supplier_id);
CREATE INDEX IF NOT EXISTS idx_stock_mutations_product_id ON public.stock_mutations (product_id);
CREATE INDEX IF NOT EXISTS idx_vouchers_bonus_product_id ON public.vouchers (bonus_product_id);
CREATE INDEX IF NOT EXISTS idx_shifts_handover_to_user_id ON public.shifts (handover_to_user_id);

-- 2. Saved time monetary credit column (anti PS3 -> PS5 arbitrage)
ALTER TABLE public.members
  ADD COLUMN IF NOT EXISTS saved_credit_rp integer NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'members_saved_credit_nonneg_chk') THEN
    ALTER TABLE public.members
      ADD CONSTRAINT members_saved_credit_nonneg_chk CHECK (saved_credit_rp >= 0);
  END IF;
END $$;

-- 3. Fix ephemeral cleanup column name (rate_limits.window_start, not reset_at)
CREATE OR REPLACE FUNCTION public.cleanup_ephemeral_tables()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_idem integer := 0;
  v_rl integer := 0;
  v_otp integer := 0;
BEGIN
  DELETE FROM public.idempotency_keys WHERE created_at < now() - interval '7 days';
  GET DIAGNOSTICS v_idem = ROW_COUNT;
  DELETE FROM public.rate_limits WHERE window_start < now() - interval '1 day';
  GET DIAGNOSTICS v_rl = ROW_COUNT;
  DELETE FROM public.auth_otps WHERE expires_at < now() - interval '1 day';
  GET DIAGNOSTICS v_otp = ROW_COUNT;
  RETURN jsonb_build_object('idempotency_deleted', v_idem, 'rate_limits_deleted', v_rl, 'otps_deleted', v_otp, 'ran_at', now());
END;
$function$;

REVOKE ALL ON FUNCTION public.cleanup_ephemeral_tables() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_ephemeral_tables() TO service_role;

-- 4. Enable pg_cron and schedule nightly cleanup (20:00 UTC = 03:00 WIB)
CREATE EXTENSION IF NOT EXISTS pg_cron;
SELECT cron.schedule('cleanup-ephemeral-nightly', '0 20 * * *', $$SELECT public.cleanup_ephemeral_tables()$$);

-- 5. Anti cross-tier arbitrage RPCs (redeem, TV check-in, TV check-out, wallet order)
CREATE OR REPLACE FUNCTION public.redeem_member_points_time_atomic(
  p_member_id bigint,
  p_tier_id bigint,
  p_minutes integer,
  p_actor text DEFAULT 'member-portal'::text,
  p_idem_key text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cfg jsonb;
  v_m public.members%ROWTYPE;
  v_tier public.pricing%ROWTYPE;
  v_max_rate integer;
  v_eff_rate integer;
  v_cost integer;
  v_new_poin integer;
  v_new_saved integer;
  v_new_credit integer;
  v_ref_key text;
  v_clean_idem text;
BEGIN
  v_cfg := public.member_points_config();
  IF NOT COALESCE((v_cfg->>'active_now')::boolean, false) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'points_not_active_yet', 'detail', 'Program poin member baru berlaku mulai 6 Januari 2027.');
  END IF;
  IF p_minutes IS NULL OR p_minutes < 30 OR p_minutes > 1440 THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'invalid_minutes', 'detail', 'Durasi tukar poin minimal 30 menit (maks. 1440 menit).');
  END IF;
  SELECT COALESCE(max(price_per_hour), 0) INTO v_max_rate FROM public.pricing WHERE is_active = true;
  IF p_tier_id IS NOT NULL AND p_tier_id > 0 THEN
    SELECT * INTO v_tier FROM public.pricing WHERE id = p_tier_id AND is_active = true;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'tier_not_found', 'detail', 'Paket tarif tidak ditemukan.');
    END IF;
  END IF;
  v_eff_rate := GREATEST(COALESCE(v_tier.price_per_hour, 0), v_max_rate);
  v_cost := round(((v_eff_rate::numeric * p_minutes) / 60.0) / 100.0)::integer * 100;
  IF v_cost <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'invalid_cost', 'detail', 'Nilai poin tidak valid.');
  END IF;

  SELECT * INTO v_m FROM public.members WHERE id = p_member_id AND is_active = true FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'member_not_found', 'detail', 'Profil member tidak ditemukan.');
  END IF;

  v_clean_idem := left(trim(COALESCE(p_idem_key, '')), 100);
  IF length(v_clean_idem) >= 8 THEN
    v_ref_key := 'redeem_t:' || v_m.id || ':' || v_clean_idem;
    IF EXISTS (SELECT 1 FROM public.member_mutasi WHERE ref_key = v_ref_key) THEN
      RETURN jsonb_build_object(
        'ok', true, 'deduplicated', true, 'target', 'time', 'points_used', v_cost, 'minutes_added', p_minutes,
        'tier_name', 'Universal (PS3/PS4/PS5)', 'rate_per_hour', v_eff_rate,
        'poin', COALESCE(v_m.poin, 0), 'saved_minutes', COALESCE(v_m.saved_minutes, 0),
        'saved_credit_rp', COALESCE(v_m.saved_credit_rp, 0), 'saldo', COALESCE(v_m.saldo, 0)
      );
    END IF;
  ELSE
    v_ref_key := NULL;
  END IF;

  IF COALESCE(v_m.poin, 0) < v_cost THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'points_insufficient', 'detail', format('Poin tidak cukup (butuh %s pt, tersedia %s pt).', v_cost, COALESCE(v_m.poin, 0)));
  END IF;

  v_new_poin := COALESCE(v_m.poin, 0) - v_cost;
  v_new_saved := COALESCE(v_m.saved_minutes, 0) + p_minutes;
  v_new_credit := COALESCE(v_m.saved_credit_rp, 0) + v_cost;
  UPDATE public.members SET poin = v_new_poin, saved_minutes = v_new_saved, saved_credit_rp = v_new_credit, updated_at = now()
  WHERE id = v_m.id AND poin >= v_cost;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'points_insufficient', 'detail', 'Poin tidak mencukupi.');
  END IF;

  INSERT INTO public.member_mutasi (member_id, jenis, jumlah, saldo_akhir, keterangan, created_by, ref_key)
  VALUES
    (v_m.id, 'tukar_poin_waktu', -v_cost, COALESCE(v_m.saldo, 0), format('Tukar %s pt ke %s menit Universal (Rp%s/jam)', v_cost, p_minutes, v_eff_rate), coalesce(p_actor, v_m.kode), v_ref_key),
    (v_m.id, 'simpan_waktu', p_minutes, COALESCE(v_m.saldo, 0), format('Tukar %s poin ke waktu universal (kredit Rp%s)', v_cost, v_cost), coalesce(p_actor, v_m.kode), NULL);

  RETURN jsonb_build_object(
    'ok', true, 'target', 'time', 'points_used', v_cost, 'minutes_added', p_minutes,
    'tier_name', 'Universal (PS3/PS4/PS5)', 'rate_per_hour', v_eff_rate,
    'poin', v_new_poin, 'saved_minutes', v_new_saved, 'saved_credit_rp', v_new_credit, 'saldo', COALESCE(v_m.saldo, 0)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.tv_checkin_saved_atomic(
  p_tv_token text,
  p_user_id bigint,
  p_member_id bigint,
  p_req_minutes integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pc public.pcs%ROWTYPE;
  v_m public.members%ROWTYPE;
  v_tier public.pricing%ROWTYPE;
  v_rate integer := 0;
  v_max_credit_min integer;
  v_use_min integer;
  v_need_rp integer := 0;
  v_left_min integer;
  v_left_rp integer;
  v_exp timestamptz;
  v_sess_id bigint;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_pc FROM public.pcs WHERE tv_token = p_tv_token AND is_hidden = false FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'tv_unknown', 'detail', 'Unit TV tidak ditemukan.');
  END IF;

  SELECT * INTO v_m FROM public.members WHERE id = p_member_id AND is_active = true FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'member_not_found', 'detail', 'Profil member tidak ditemukan.');
  END IF;

  IF v_pc.status = 'in_use' AND (v_pc.is_open_billing = true OR v_pc.session_expires_at > v_now) THEN
    IF v_pc.session_member_id = v_m.id THEN
      RETURN jsonb_build_object(
        'ok', true, 'result', 'already_active',
        'pc_id', v_pc.id, 'pc_name', v_pc.name, 'device_type', v_pc.device_type,
        'remaining_seconds', CASE WHEN v_pc.is_open_billing THEN 0 ELSE GREATEST(0, floor(extract(epoch FROM (v_pc.session_expires_at - v_now)))::integer) END,
        'expires_at', v_pc.session_expires_at,
        'saved_minutes', v_m.saved_minutes, 'saved_credit_rp', COALESCE(v_m.saved_credit_rp, 0),
        'saldo', v_m.saldo, 'poin', v_m.poin
      );
    ELSE
      RETURN jsonb_build_object(
        'ok', false, 'status', 409, 'code', 'unit_busy',
        'detail', format('%s sedang dipakai pemain lain (sisa %s menit).', v_pc.name, GREATEST(1, ceil(extract(epoch FROM (v_pc.session_expires_at - v_now)) / 60.0)::integer))
      );
    END IF;
  END IF;

  IF COALESCE(v_m.saved_minutes, 0) <= 0 AND COALESCE(v_m.saved_credit_rp, 0) <= 0 THEN
    RETURN jsonb_build_object('ok', true, 'result', 'needs_time', 'pc_id', v_pc.id, 'pc_name', v_pc.name, 'device_type', v_pc.device_type, 'default_tier_id', v_pc.default_tier_id, 'saved_minutes', 0, 'saved_credit_rp', 0, 'saldo', v_m.saldo, 'poin', v_m.poin);
  END IF;

  IF v_pc.default_tier_id IS NOT NULL THEN
    SELECT * INTO v_tier FROM public.pricing WHERE id = v_pc.default_tier_id AND is_active = true;
  END IF;
  v_rate := COALESCE(v_tier.price_per_hour, 0);
  IF v_rate <= 0 THEN
    SELECT COALESCE(max(price_per_hour), 0) INTO v_rate FROM public.pricing WHERE is_active = true;
  END IF;

  IF COALESCE(v_m.saved_credit_rp, 0) > 0 AND v_rate > 0 THEN
    v_max_credit_min := floor((v_m.saved_credit_rp::numeric * 60.0) / v_rate::numeric)::integer;
    IF v_max_credit_min <= 0 THEN
      RETURN jsonb_build_object(
        'ok', false, 'status', 409, 'code', 'saved_credit_insufficient',
        'detail', format('Kredit waktu tersimpan Rp%s belum cukup untuk bermain di %s (Rp%s/jam).', v_m.saved_credit_rp, v_pc.name, v_rate)
      );
    END IF;
    IF p_req_minutes > 0 THEN
      IF p_req_minutes > v_max_credit_min THEN
        RETURN jsonb_build_object(
          'ok', false, 'status', 409, 'code', 'saved_credit_insufficient',
          'detail', format('Kredit waktu tersimpan Rp%s hanya cukup untuk %s menit di %s (Rp%s/jam).', v_m.saved_credit_rp, v_max_credit_min, v_pc.name, v_rate)
        );
      END IF;
      v_use_min := p_req_minutes;
    ELSE
      v_use_min := v_max_credit_min;
    END IF;
    v_need_rp := LEAST(v_m.saved_credit_rp, round(((v_rate::numeric * v_use_min) / 60.0) / 100.0)::integer * 100);
    IF v_use_min = v_max_credit_min AND (v_m.saved_credit_rp - v_need_rp) < ceil(v_rate::numeric / 60.0) THEN
      v_need_rp := v_m.saved_credit_rp;
    END IF;
    v_left_rp := GREATEST(0, v_m.saved_credit_rp - v_need_rp);
    IF v_left_rp = 0 THEN
      v_left_min := 0;
    ELSE
      v_left_min := GREATEST(0, floor((v_left_rp::numeric / v_m.saved_credit_rp::numeric) * GREATEST(1, v_m.saved_minutes)::numeric)::integer);
    END IF;
  ELSE
    IF p_req_minutes > 0 THEN
      v_use_min := LEAST(p_req_minutes, v_m.saved_minutes);
    ELSE
      v_use_min := v_m.saved_minutes;
    END IF;
    v_left_min := GREATEST(0, v_m.saved_minutes - v_use_min);
    v_left_rp := COALESCE(v_m.saved_credit_rp, 0);
  END IF;

  v_exp := v_now + make_interval(mins => v_use_min);

  UPDATE public.members SET saved_minutes = v_left_min, saved_credit_rp = v_left_rp, updated_at = v_now WHERE id = v_m.id;

  INSERT INTO public.member_mutasi (member_id, jenis, jumlah, saldo_akhir, keterangan, created_by)
  VALUES (
    v_m.id, 'pakai_waktu', -v_use_min, v_m.saldo,
    format('Auto login TV %s (scan QR%s)', v_pc.name, CASE WHEN v_need_rp > 0 THEN format(', kredit Rp%s', v_need_rp) ELSE '' END),
    v_m.kode
  );

  INSERT INTO public.sessions (pc_id, tier_id, tier_name, status, started_at, expires_at, minutes_purchased, total_paid, created_by, cashier, member_id)
  VALUES (v_pc.id, COALESCE(v_tier.id, v_pc.default_tier_id), COALESCE(v_tier.tier_name, 'Member'), 'active', v_now, v_exp, v_use_min, 0, p_user_id, 'tv-qr', v_m.id)
  RETURNING id INTO v_sess_id;

  INSERT INTO public.transactions (pc_id, pc_name, session_id, kind, tier, price_per_hour, start_time, end_time, duration_minutes, amount_paid, pay_method, cashier, note, member_id)
  VALUES (v_pc.id, v_pc.name, v_sess_id, 'saved_minutes', COALESCE(v_tier.tier_name, 'Member'), v_rate, v_now, v_exp, v_use_min, 0, 'saved_minutes', 'tv-qr', format('TV QR %s%s', v_m.kode, CASE WHEN v_need_rp > 0 THEN format(' (kredit Rp%s)', v_need_rp) ELSE '' END), v_m.id);

  UPDATE public.pcs SET
    status = 'in_use', active_tier = COALESCE(v_tier.tier_name, 'Member'), session_started_at = v_now, session_expires_at = v_exp,
    session_cashier = v_m.kode, session_minutes = v_use_min, session_total_paid = 0,
    session_member_id = v_m.id, session_member_name = v_m.nama, is_open_billing = false, is_paused = false
  WHERE id = v_pc.id;

  INSERT INTO public.notifications (category, severity, title, body, link_tab)
  VALUES ('member', 'info', format('%s Login ke %s', v_m.nama, v_pc.name), format('Scan QR TV · pakai %s mnt tersimpan%s', v_use_min, CASE WHEN v_need_rp > 0 THEN format(' (Rp%s)', v_need_rp) ELSE '' END), 'grid');

  RETURN jsonb_build_object(
    'ok', true, 'result', 'started', 'pay_method', 'saved_minutes',
    'minutes_used', v_use_min, 'credit_used_rp', v_need_rp, 'amount_paid', 0,
    'remaining_seconds', v_use_min * 60, 'expires_at', v_exp,
    'pc_id', v_pc.id, 'pc_name', v_pc.name, 'device_type', v_pc.device_type,
    'saved_minutes', v_left_min, 'saved_credit_rp', v_left_rp, 'saldo', v_m.saldo, 'poin', v_m.poin
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.tv_checkout_atomic(p_tv_token text, p_member_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pc public.pcs%ROWTYPE;
  v_m public.members%ROWTYPE;
  v_sess public.sessions%ROWTYPE;
  v_tx_pay text;
  v_rate integer := 0;
  v_rem_sec integer;
  v_save_min integer;
  v_credit_rp integer := 0;
  v_new_saved integer;
  v_new_credit integer;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_pc FROM public.pcs WHERE tv_token = p_tv_token FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'tv_unknown', 'detail', 'Unit TV tidak ditemukan.');
  END IF;

  IF v_pc.status <> 'in_use' OR v_pc.session_member_id IS DISTINCT FROM p_member_id THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'not_your_session', 'detail', 'Sesi di TV ini bukan milik akun Anda.');
  END IF;

  SELECT * INTO v_m FROM public.members WHERE id = p_member_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'member_not_found', 'detail', 'Profil member tidak ditemukan.');
  END IF;

  SELECT * INTO v_sess FROM public.sessions WHERE pc_id = v_pc.id AND status = 'active' ORDER BY id DESC LIMIT 1;
  SELECT lower(pay_method) INTO v_tx_pay FROM public.transactions WHERE pc_id = v_pc.id AND is_void = false AND (v_sess.id IS NULL OR session_id = v_sess.id) ORDER BY id DESC LIMIT 1;

  IF COALESCE(v_sess.tier_id, v_pc.default_tier_id) IS NOT NULL THEN
    SELECT COALESCE(price_per_hour, 0) INTO v_rate FROM public.pricing WHERE id = COALESCE(v_sess.tier_id, v_pc.default_tier_id) AND is_active = true;
  END IF;
  IF v_rate <= 0 AND v_pc.active_tier IS NOT NULL THEN
    SELECT COALESCE(price_per_hour, 0) INTO v_rate FROM public.pricing WHERE lower(tier_name) = lower(v_pc.active_tier) AND is_active = true LIMIT 1;
  END IF;

  v_rem_sec := CASE WHEN v_pc.session_expires_at IS NOT NULL THEN GREATEST(0, floor(extract(epoch FROM (v_pc.session_expires_at - v_now)))::integer) ELSE 0 END;
  v_save_min := floor(v_rem_sec / 60.0)::integer;
  IF v_save_min > 0 AND v_rate > 0 THEN
    IF COALESCE(v_pc.session_total_paid, 0) = 0 AND v_tx_pay = 'free' THEN
      v_credit_rp := 0;
    ELSE
      v_credit_rp := round(((v_rate::numeric * v_save_min) / 60.0) / 100.0)::integer * 100;
      IF COALESCE(v_pc.session_total_paid, 0) > 0 THEN
        v_credit_rp := LEAST(v_credit_rp, v_pc.session_total_paid);
      END IF;
    END IF;
  END IF;

  v_new_saved := COALESCE(v_m.saved_minutes, 0) + v_save_min;
  v_new_credit := COALESCE(v_m.saved_credit_rp, 0) + v_credit_rp;

  UPDATE public.pcs SET
    status = 'available', session_expires_at = NULL, session_minutes = 0, session_total_paid = 0,
    session_member_id = NULL, session_member_name = NULL, is_paused = false, is_open_billing = false
  WHERE id = v_pc.id;

  UPDATE public.sessions SET status = 'ended', ended_at = v_now, end_reason = 'member_checkout'
  WHERE pc_id = v_pc.id AND status = 'active';

  IF v_save_min > 0 THEN
    UPDATE public.members SET saved_minutes = v_new_saved, saved_credit_rp = v_new_credit, updated_at = v_now WHERE id = v_m.id;
    INSERT INTO public.member_mutasi (member_id, jenis, jumlah, saldo_akhir, keterangan, created_by)
    VALUES (
      v_m.id, 'simpan_waktu', v_save_min, v_m.saldo,
      format('Keluar TV %s — sisa %sm disimpan kembali%s', v_pc.name, v_save_min, CASE WHEN v_credit_rp > 0 THEN format(' (kredit Rp%s)', v_credit_rp) ELSE '' END),
      v_m.kode
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true, 'pc_id', v_pc.id,
    'saved_back_minutes', v_save_min, 'saved_back_credit_rp', v_credit_rp,
    'saved_minutes', v_new_saved, 'saved_credit_rp', v_new_credit,
    'saldo', v_m.saldo, 'poin', v_m.poin
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.member_order_wallet_atomic(
  p_member_id bigint,
  p_pc_id bigint,
  p_order_type text,
  p_pay_method text,
  p_tier_id bigint,
  p_minutes integer,
  p_items jsonb,
  p_order_code text,
  p_receipt_token text,
  p_actor text DEFAULT 'member-portal'::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_m public.members%ROWTYPE;
  v_pc public.pcs%ROWTYPE;
  v_tier public.pricing%ROWTYPE;
  v_pr public.products%ROWTYPE;
  v_agg record;
  v_elem jsonb;
  v_snap jsonb := '[]'::jsonb;
  v_base bigint := 0;
  v_need_rp integer := 0;
  v_max_eq integer := 0;
  v_pts integer := 0;
  v_new_saldo integer;
  v_new_saved integer;
  v_new_credit integer;
  v_ord_id bigint;
  v_sale_id bigint;
  v_sess_id bigint;
  v_now timestamptz := now();
  v_base_start timestamptz;
  v_exp timestamptz;
  v_keep boolean;
BEGIN
  IF p_pay_method NOT IN ('saldo', 'saved_minutes') THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'invalid_method', 'detail', 'Metode bayar tidak valid.');
  END IF;
  IF p_order_type NOT IN ('session', 'extend', 'fnb') THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'invalid_order_type', 'detail', 'Jenis pesanan tidak valid.');
  END IF;
  IF p_order_type = 'fnb' AND p_pay_method = 'saved_minutes' THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'invalid_method', 'detail', 'Sisa waktu tidak bisa dipakai untuk F&B.');
  END IF;

  SELECT * INTO v_m FROM public.members WHERE id = p_member_id AND is_active = true FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'member_not_found', 'detail', 'Member tidak ditemukan.');
  END IF;

  SELECT * INTO v_pc FROM public.pcs WHERE id = p_pc_id AND is_hidden = false FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'pc_hidden', 'detail', 'Unit tidak tersedia.');
  END IF;

  IF p_order_type = 'fnb' THEN
    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 OR jsonb_array_length(p_items) > 20 THEN
      RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'empty_items', 'detail', 'Pilih minimal 1 menu F&B.');
    END IF;
    FOR v_agg IN
      SELECT
        (e->>'product_id')::bigint AS pid,
        SUM((e->>'qty')::integer)::integer AS total_qty,
        left(string_agg(NULLIF(trim(COALESCE(e->>'note', '')), ''), '; '), 160) AS note
      FROM jsonb_array_elements(p_items) e
      GROUP BY (e->>'product_id')::bigint
      ORDER BY (e->>'product_id')::bigint ASC
    LOOP
      IF v_agg.total_qty < 1 OR v_agg.total_qty > 100 THEN
        RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'invalid_qty', 'detail', 'Jumlah item F&B tidak valid (1-100).');
      END IF;
      SELECT * INTO v_pr FROM public.products WHERE id = v_agg.pid AND is_active = true FOR UPDATE;
      IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'product_not_found', 'detail', 'Produk tidak ditemukan.');
      END IF;
      IF v_pr.stok IS NOT NULL AND v_pr.stok < v_agg.total_qty THEN
        RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'stock_insufficient', 'detail', format('Stok %s tidak cukup.', v_pr.nama));
      END IF;
      v_base := v_base + (v_pr.harga::bigint * v_agg.total_qty::bigint);
      v_snap := v_snap || jsonb_build_array(jsonb_build_object(
        'product_id', v_pr.id, 'nama', v_pr.nama, 'qty', v_agg.total_qty, 'harga', v_pr.harga, 'subtotal', v_pr.harga * v_agg.total_qty
      ) || CASE WHEN COALESCE(v_agg.note, '') <> '' THEN jsonb_build_object('note', v_agg.note) ELSE '{}'::jsonb END);
    END LOOP;
    IF v_base < 0 OR v_base > 100000000 OR v_m.saldo < v_base THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'saldo_insufficient', 'detail', format('Saldo member kurang (tersisa Rp%s).', v_m.saldo));
    END IF;
    v_new_saldo := v_m.saldo - v_base::integer;
    UPDATE public.members SET saldo = v_new_saldo, updated_at = v_now WHERE id = v_m.id AND saldo >= v_base::integer;
    INSERT INTO public.member_mutasi (member_id, jenis, jumlah, saldo_akhir, keterangan, created_by)
    VALUES (v_m.id, 'pakai_saldo', -v_base::integer, v_new_saldo, format('Pesan F&B %s (%s)', p_order_code, v_pc.name), v_m.kode);
    INSERT INTO public.pos_sales (pay_method, seat, note, total, cashier, receipt_token, member_id)
    VALUES ('saldo', v_pc.name, 'Order ' || p_order_code, v_base::integer, 'member-portal', p_receipt_token, v_m.id)
    RETURNING id INTO v_sale_id;
    FOR v_elem IN SELECT * FROM jsonb_array_elements(v_snap) LOOP
      INSERT INTO public.pos_sale_items (sale_id, product_id, nama, harga, qty, subtotal)
      VALUES (v_sale_id, (v_elem->>'product_id')::bigint, v_elem->>'nama', (v_elem->>'harga')::integer, (v_elem->>'qty')::integer, (v_elem->>'subtotal')::integer);
      UPDATE public.products SET stok = stok - (v_elem->>'qty')::integer
      WHERE id = (v_elem->>'product_id')::bigint AND stok IS NOT NULL AND stok >= (v_elem->>'qty')::integer;
    END LOOP;
    INSERT INTO public.self_orders (order_code, pc_id, pc_name, order_type, tier_id, minutes, items_json, base_amount, unique_code, total_amount, pay_method, member_id, status, approved_by, resolved_at, expires_at)
    VALUES (p_order_code, v_pc.id, v_pc.name, 'fnb', NULL, 0, v_snap::text, v_base::integer, 0, v_base::integer, 'saldo', v_m.id, 'approved', 'saldo:' || v_m.kode, v_now, v_now + interval '15 minutes')
    RETURNING id INTO v_ord_id;
    RETURN jsonb_build_object(
      'ok', true, 'order_id', v_ord_id, 'order_code', p_order_code, 'base_amount', v_base::integer,
      'items', v_snap, 'points_earned', 0, 'saldo', v_new_saldo,
      'saved_minutes', v_m.saved_minutes, 'saved_credit_rp', COALESCE(v_m.saved_credit_rp, 0), 'poin', COALESCE(v_m.poin, 0)
    );
  END IF;

  IF p_minutes IS NULL OR p_minutes < 60 OR p_minutes > 1440 THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'invalid_minutes', 'detail', 'Durasi minimal 1 jam (60 sampai 1440 menit).');
  END IF;
  SELECT * INTO v_tier FROM public.pricing WHERE id = COALESCE(p_tier_id, v_pc.default_tier_id) AND is_active = true;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'tier_required', 'detail', 'Pilih paket tarif terlebih dahulu.');
  END IF;

  v_new_saldo := v_m.saldo;
  v_new_saved := v_m.saved_minutes;
  v_new_credit := COALESCE(v_m.saved_credit_rp, 0);
  IF p_pay_method = 'saved_minutes' THEN
    v_need_rp := round(((v_tier.price_per_hour::numeric * p_minutes) / 60.0) / 100.0)::integer * 100;
    IF COALESCE(v_m.saved_credit_rp, 0) > 0 THEN
      IF v_m.saved_credit_rp < v_need_rp THEN
        v_max_eq := floor((v_m.saved_credit_rp::numeric * 60.0) / GREATEST(1, v_tier.price_per_hour)::numeric)::integer;
        RETURN jsonb_build_object(
          'ok', false, 'status', 409, 'code', 'saved_credit_insufficient',
          'detail', format('Kredit waktu tersimpan Rp%s tidak cukup untuk %s menit %s (butuh Rp%s — setara %s menit).', v_m.saved_credit_rp, p_minutes, v_tier.tier_name, v_need_rp, v_max_eq)
        );
      END IF;
      v_new_credit := v_m.saved_credit_rp - v_need_rp;
      v_new_saved := CASE WHEN v_new_credit = 0 THEN 0 ELSE GREATEST(0, floor((v_new_credit::numeric / v_m.saved_credit_rp::numeric) * GREATEST(1, v_m.saved_minutes)::numeric)::integer) END;
      UPDATE public.members SET saved_minutes = v_new_saved, saved_credit_rp = v_new_credit, updated_at = v_now WHERE id = v_m.id AND saved_credit_rp >= v_need_rp;
    ELSE
      IF v_m.saved_minutes < p_minutes THEN
        RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'saved_minutes_insufficient', 'detail', format('Sisa waktu tersimpan Anda hanya %s menit.', v_m.saved_minutes));
      END IF;
      v_new_saved := v_m.saved_minutes - p_minutes;
      UPDATE public.members SET saved_minutes = v_new_saved, updated_at = v_now WHERE id = v_m.id AND saved_minutes >= p_minutes;
    END IF;
    INSERT INTO public.member_mutasi (member_id, jenis, jumlah, saldo_akhir, keterangan, created_by)
    VALUES (v_m.id, 'pakai_waktu', -p_minutes, v_m.saldo, format('Pakai %sm %s di %s (%s%s)', p_minutes, v_tier.tier_name, v_pc.name, p_order_code, CASE WHEN v_need_rp > 0 AND COALESCE(v_m.saved_credit_rp, 0) > 0 THEN format(', kredit Rp%s', v_need_rp) ELSE '' END), v_m.kode);
  ELSE
    v_base := round(((v_tier.price_per_hour::numeric * p_minutes) / 60.0) / 100.0)::bigint * 100;
    IF v_m.discount_pct > 0 THEN
      v_base := GREATEST(0, v_base - round((v_base * v_m.discount_pct) / 100.0)::bigint);
    END IF;
    IF v_m.saldo < v_base THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'saldo_insufficient', 'detail', format('Saldo member kurang (tersisa Rp%s).', v_m.saldo));
    END IF;
    v_new_saldo := v_m.saldo - v_base::integer;
    UPDATE public.members SET saldo = v_new_saldo, updated_at = v_now WHERE id = v_m.id AND saldo >= v_base::integer;
    INSERT INTO public.member_mutasi (member_id, jenis, jumlah, saldo_akhir, keterangan, created_by)
    VALUES (v_m.id, 'pakai_saldo', -v_base::integer, v_new_saldo, format('Bayar %sm di %s (%s)', p_minutes, v_pc.name, p_order_code), v_m.kode);
  END IF;

  v_keep := (v_pc.status = 'in_use' AND v_pc.session_expires_at IS NOT NULL AND v_pc.session_expires_at > v_now);
  v_base_start := CASE WHEN v_keep THEN v_pc.session_expires_at ELSE v_now END;
  v_exp := v_base_start + make_interval(mins => p_minutes);
  UPDATE public.pcs SET
    status = 'in_use',
    active_tier = COALESCE(v_tier.tier_name, v_pc.active_tier),
    session_started_at = CASE WHEN v_keep THEN v_pc.session_started_at ELSE v_now END,
    session_expires_at = v_exp,
    session_minutes = CASE WHEN v_keep THEN COALESCE(v_pc.session_minutes, 0) ELSE 0 END + p_minutes,
    session_total_paid = CASE WHEN v_keep THEN COALESCE(v_pc.session_total_paid, 0) ELSE 0 END + v_base::integer,
    session_cashier = v_m.kode,
    session_member_id = v_m.id,
    session_member_name = v_m.nama
  WHERE id = v_pc.id;
  INSERT INTO public.sessions (pc_id, tier_id, tier_name, status, started_at, expires_at, minutes_purchased, total_paid, cashier, member_id)
  VALUES (v_pc.id, v_tier.id, v_tier.tier_name, 'active', v_now, v_exp, p_minutes, v_base::integer, p_actor, v_m.id)
  RETURNING id INTO v_sess_id;
  INSERT INTO public.transactions (pc_id, pc_name, session_id, kind, tier, price_per_hour, start_time, end_time, duration_minutes, amount_paid, pay_method, cashier, note, member_id, receipt_token)
  VALUES (v_pc.id, v_pc.name, v_sess_id, CASE WHEN p_pay_method = 'saved_minutes' THEN 'saved_minutes' ELSE 'sale' END, v_tier.tier_name, v_tier.price_per_hour, v_now, v_exp, p_minutes, v_base::integer, p_pay_method, p_actor, p_order_code, v_m.id, p_receipt_token);
  IF p_pay_method = 'saldo' AND v_base > 0 THEN
    v_pts := public.award_member_points_if_active(v_m.id, v_base::integer, 'ORD-' || p_order_code, p_actor);
  END IF;
  INSERT INTO public.self_orders (order_code, pc_id, pc_name, order_type, tier_id, minutes, items_json, base_amount, unique_code, total_amount, pay_method, member_id, status, approved_by, resolved_at, expires_at)
  VALUES (p_order_code, v_pc.id, v_pc.name, p_order_type, v_tier.id, p_minutes, NULL, v_base::integer, 0, v_base::integer, p_pay_method, v_m.id, 'approved', p_pay_method || ':' || v_m.kode, v_now, v_now + interval '15 minutes')
  RETURNING id INTO v_ord_id;
  RETURN jsonb_build_object(
    'ok', true, 'order_id', v_ord_id, 'order_code', p_order_code, 'base_amount', v_base::integer,
    'credit_used_rp', CASE WHEN p_pay_method = 'saved_minutes' THEN v_need_rp ELSE 0 END,
    'points_earned', v_pts, 'saldo', v_new_saldo, 'saved_minutes', v_new_saved,
    'saved_credit_rp', v_new_credit, 'poin', COALESCE(v_m.poin, 0) + v_pts
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.redeem_member_points_time_atomic(bigint, bigint, integer, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_member_points_time_atomic(bigint, bigint, integer, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.tv_checkin_saved_atomic(text, bigint, bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tv_checkin_saved_atomic(text, bigint, bigint, integer) TO service_role;
REVOKE ALL ON FUNCTION public.tv_checkout_atomic(text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tv_checkout_atomic(text, bigint) TO service_role;
REVOKE ALL ON FUNCTION public.member_order_wallet_atomic(bigint, bigint, text, text, bigint, integer, jsonb, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.member_order_wallet_atomic(bigint, bigint, text, text, bigint, integer, jsonb, text, text, text) TO service_role;
