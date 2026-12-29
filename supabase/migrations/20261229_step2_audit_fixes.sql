-- ArenaOS Step 2 Audit Fixes (2026-12-29)
-- 1. Enforce app_settings.handover_require_attendance inside handover_shift_cash_atomic (default false -> zero behavior change until owner turns ON).
-- 2. Add record_member_play_activity_atomic to update members.total_minutes_played, streak_days, last_played_date, and award post-Jan 6 referral bonus once.
-- 3. Extend cleanup_ephemeral_tables() to expire overdue pending_dp bookings (hold_expires_at < now()).

CREATE OR REPLACE FUNCTION public.handover_shift_cash_atomic(
  p_shift_id bigint,
  p_actor_user_id bigint,
  p_actor_username text,
  p_is_owner boolean,
  p_next_user_id bigint,
  p_kas_fisik_joint integer,
  p_kas_ditinggal integer,
  p_catatan text DEFAULT NULL::text,
  p_joint_confirmed boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sh public.shifts%ROWTYPE; v_next public.users%ROWTYPE; v_sum jsonb;
  v_seh integer; v_sel integer; v_setoran integer; v_float integer; v_note text;
  v_now timestamptz := now(); v_new_shift public.shifts%ROWTYPE; v_closed_shift public.shifts%ROWTYPE;
  v_risk integer := 0;
  v_req_att boolean := false;
BEGIN
  IF NOT COALESCE(p_joint_confirmed, false) THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'joint_confirm_required', 'detail', 'Centang konfirmasi bahwa kedua kasir sudah menghitung laci bersama.');
  END IF;
  IF p_kas_fisik_joint IS NULL OR p_kas_fisik_joint < 0 OR p_kas_fisik_joint > 200000000 THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'invalid_kas_fisik', 'detail', 'Masukkan nominal uang fisik hasil hitung bersama (minimal Rp 0).');
  END IF;
  IF p_kas_ditinggal IS NULL OR p_kas_ditinggal < 0 THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'invalid_ditinggal', 'detail', 'Masukkan nominal uang yang ditinggal di laci untuk kasir berikutnya.');
  END IF;
  IF p_kas_ditinggal > p_kas_fisik_joint THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'ditinggal_exceeds_fisik', 'detail', 'Uang yang ditinggal di laci tidak boleh lebih besar dari uang fisik yang dihitung.');
  END IF;
  SELECT * INTO v_sh FROM public.shifts WHERE id = p_shift_id FOR UPDATE;
  IF NOT FOUND OR v_sh.status <> 'buka' THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'shift_not_open', 'detail', 'Shift aktif tidak ditemukan atau sudah ditutup.');
  END IF;
  IF (v_sh.opened_by IS DISTINCT FROM p_actor_user_id) AND NOT COALESCE(p_is_owner, false) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'not_shift_owner', 'detail', format('Hanya penanggung jawab Shift #%s atau owner yang bisa melakukan serah terima.', v_sh.id));
  END IF;
  SELECT * INTO v_next FROM public.users WHERE id = p_next_user_id AND is_active = true;
  IF NOT FOUND OR v_next.role NOT IN ('cashier', 'supervisor', 'teknisi', 'owner', 'admin', 'developer') THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'next_cashier_not_found', 'detail', 'Akun kasir penerima tidak ditemukan atau tidak aktif.');
  END IF;
  IF v_next.id = v_sh.opened_by THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'same_cashier', 'detail', 'Pilih kasir penerima yang berbeda dari pemegang shift sekarang.');
  END IF;

  SELECT COALESCE(trim(both '"' from lower(COALESCE(value_json, 'false'))) = 'true', false)
  INTO v_req_att
  FROM public.app_settings WHERE key = 'handover_require_attendance' LIMIT 1;
  IF COALESCE(v_req_att, false) AND NOT COALESCE(p_is_owner, false) THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.attendances
      WHERE user_id = v_next.id AND clock_out IS NULL
    ) THEN
      RETURN jsonb_build_object(
        'ok', false, 'status', 409, 'code', 'next_cashier_not_clocked_in',
        'detail', format('%s belum absen masuk di lokasi rental. Wajib absen masuk dulu sebelum serah terima.', COALESCE(v_next.full_name, v_next.username))
      );
    END IF;
  END IF;

  v_sum := public.compute_shift_cash_summary(v_sh.id);
  v_seh := COALESCE((v_sum->>'kas_seharusnya')::integer, 0);
  v_sel := p_kas_fisik_joint - v_seh;
  v_setoran := p_kas_fisik_joint - p_kas_ditinggal;
  v_float := public.get_float_standar();
  v_note := NULLIF(left(trim(COALESCE(p_catatan, '')), 400), '');
  IF v_sel <> 0 AND v_note IS NULL THEN
    RETURN jsonb_build_object(
      'ok', false, 'status', 422, 'code', 'note_required',
      'detail', format('Ada selisih %sRp %s (seharusnya Rp %s, fisik Rp %s). Mohon tulis keterangan singkat sebelum serah terima.',
        CASE WHEN v_sel > 0 THEN '+' ELSE '-' END,
        replace(to_char(abs(v_sel), 'FM999,999,999'), ',', '.'),
        replace(to_char(v_seh, 'FM999,999,999'), ',', '.'),
        replace(to_char(p_kas_fisik_joint, 'FM999,999,999'), ',', '.')
      ),
      'kas_seharusnya', v_seh, 'selisih', v_sel, 'kas_fisik', p_kas_fisik_joint
    );
  END IF;
  IF v_float IS NOT NULL AND p_kas_ditinggal < v_float AND v_note IS NULL THEN
    RETURN jsonb_build_object(
      'ok', false, 'status', 422, 'code', 'below_float_note_required',
      'detail', format('Uang ditinggal (Rp %s) di bawah target uang kembalian Owner (Rp %s). Mohon tulis alasan singkat.',
        replace(to_char(p_kas_ditinggal, 'FM999,999,999'), ',', '.'),
        replace(to_char(v_float, 'FM999,999,999'), ',', '.')
      ),
      'float_standar', v_float
    );
  END IF;
  UPDATE public.shifts SET
    status = 'tutup', closed_at = v_now, closed_by = p_actor_username,
    kas_fisik = p_kas_fisik_joint, kas_seharusnya = v_seh, selisih = v_sel,
    kas_ditinggal = p_kas_ditinggal, setoran = v_setoran, catatan = v_note,
    handover_to = v_next.username, handover_to_user_id = v_next.id, handover_at = v_now,
    handover_note = v_note, kas_fisik_counted_at = v_now,
    kas_fisik_counted_by = format('%s + %s', p_actor_username, v_next.username),
    handover_status = 'joint_handover'
  WHERE id = v_sh.id RETURNING * INTO v_closed_shift;
  INSERT INTO public.shifts (opened_by, kas_awal, status, opened_at, prev_shift_id, kas_awal_note, handover_status)
  VALUES (v_next.id, p_kas_ditinggal, 'buka', v_now, v_sh.id,
    CASE WHEN v_note IS NOT NULL THEN 'Serah terima bersama: ' || v_note ELSE format('Serah terima bersama dari %s (Shift #%s)', p_actor_username, v_sh.id) END,
    'active_from_handover')
  RETURNING * INTO v_new_shift;
  IF v_sel <> 0 THEN
    v_risk := CASE WHEN abs(v_sel) >= 50000 THEN 15 WHEN abs(v_sel) >= 10000 THEN 8 ELSE 4 END;
  END IF;
  INSERT INTO public.audit_logs (actor, action, target, detail, risk_points)
  VALUES (p_actor_username, 'shift_handover_cash', format('Shift #%s -> #%s', v_sh.id, v_new_shift.id),
    format('Serah terima ke %s | Fisik Rp%s | Seharusnya Rp%s | Selisih Rp%s | Ditinggal Rp%s | Setoran Rp%s%s',
      v_next.username, p_kas_fisik_joint, v_seh, v_sel, p_kas_ditinggal, v_setoran,
      CASE WHEN v_note IS NOT NULL THEN ' | ' || v_note ELSE '' END), v_risk);
  IF v_float IS NOT NULL AND p_kas_ditinggal <> v_float THEN
    INSERT INTO public.audit_logs (actor, action, target, detail, risk_points)
    VALUES (p_actor_username, 'kas_awal_off_float', format('Shift #%s', v_new_shift.id),
      format('Uang ditinggal Rp%s berbeda dari target Owner Rp%s%s', p_kas_ditinggal, v_float, CASE WHEN v_note IS NOT NULL THEN ' | ' || v_note ELSE '' END), 0);
  END IF;
  RETURN jsonb_build_object(
    'ok', true, 'closed_shift', to_jsonb(v_closed_shift), 'opened_shift', to_jsonb(v_new_shift),
    'summary', v_sum, 'next_cashier', jsonb_build_object('id', v_next.id, 'username', v_next.username, 'full_name', COALESCE(v_next.full_name, v_next.username)),
    'float_standar', v_float
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_member_play_activity_atomic(
  p_member_id bigint,
  p_minutes integer,
  p_paid_rp integer DEFAULT 0,
  p_ref text DEFAULT NULL::text,
  p_actor text DEFAULT 'system'::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_m public.members%ROWTYPE;
  v_inv public.members%ROWTYPE;
  v_today date := (now() AT TIME ZONE 'Asia/Jakarta')::date;
  v_add_min integer := GREATEST(0, LEAST(1440, COALESCE(p_minutes, 0)));
  v_paid integer := GREATEST(0, LEAST(100000000, COALESCE(p_paid_rp, 0)));
  v_new_total integer;
  v_new_streak integer;
  v_ref_bonus integer := 0;
  v_cfg jsonb;
  v_ins_id bigint;
  v_actor text := COALESCE(NULLIF(left(trim(p_actor), 64), ''), 'system');
BEGIN
  IF p_member_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'missing_member');
  END IF;
  SELECT * INTO v_m FROM public.members WHERE id = p_member_id AND is_active = true FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'member_not_found');
  END IF;

  v_new_total := COALESCE(v_m.total_minutes_played, 0) + v_add_min;
  IF v_m.last_played_date = v_today THEN
    v_new_streak := GREATEST(1, COALESCE(v_m.streak_days, 1));
  ELSIF v_m.last_played_date = (v_today - 1) THEN
    v_new_streak := COALESCE(v_m.streak_days, 0) + 1;
  ELSE
    v_new_streak := 1;
  END IF;

  UPDATE public.members SET
    total_minutes_played = v_new_total,
    streak_days = v_new_streak,
    last_played_date = v_today,
    updated_at = now()
  WHERE id = v_m.id;

  IF v_m.referred_by_member_id IS NOT NULL AND v_m.referral_rewarded_at IS NULL AND v_new_total >= 60 AND v_paid > 0 THEN
    v_cfg := public.member_points_config();
    IF COALESCE((v_cfg->>'active_now')::boolean, false) THEN
      SELECT LEAST(50000, GREATEST(0, COALESCE(NULLIF(regexp_replace(value_json, '[^0-9]', '', 'g'), '')::integer, 1000)))
      INTO v_ref_bonus
      FROM public.app_settings WHERE key = 'referral_bonus_points' LIMIT 1;
      v_ref_bonus := COALESCE(v_ref_bonus, 1000);
      IF v_ref_bonus > 0 THEN
        SELECT * INTO v_inv FROM public.members WHERE id = v_m.referred_by_member_id AND is_active = true FOR UPDATE;
        IF FOUND THEN
          INSERT INTO public.member_mutasi (member_id, jenis, jumlah, saldo_akhir, keterangan, created_by, ref_key)
          VALUES (v_inv.id, 'dapat_poin', v_ref_bonus, COALESCE(v_inv.saldo, 0),
            format('Bonus referral %s selesai >=1 jam main (%s)', v_m.nama, COALESCE(NULLIF(left(trim(p_ref), 60), ''), '-')),
            v_actor, 'referral:' || v_m.id)
          ON CONFLICT (ref_key) WHERE ref_key IS NOT NULL DO NOTHING
          RETURNING id INTO v_ins_id;
          IF v_ins_id IS NOT NULL THEN
            UPDATE public.members SET poin = COALESCE(poin, 0) + v_ref_bonus, updated_at = now() WHERE id = v_inv.id;
            UPDATE public.members SET referral_rewarded_at = now(), updated_at = now() WHERE id = v_m.id AND referral_rewarded_at IS NULL;
          ELSE
            v_ref_bonus := 0;
          END IF;
        ELSE
          v_ref_bonus := 0;
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object('ok', true, 'total_minutes_played', v_new_total, 'streak_days', v_new_streak, 'referral_bonus_awarded', v_ref_bonus);
END;
$function$;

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
  v_err integer := 0;
  v_cmd integer := 0;
  v_bk integer := 0;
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
  UPDATE public.bookings
  SET status = 'cancelled',
      note = left(COALESCE(NULLIF(note, '') || ' | ', '') || 'Hold DP 15m kadaluarsa', 200),
      updated_at = now()
  WHERE status = 'pending_dp' AND hold_expires_at IS NOT NULL AND hold_expires_at < now();
  GET DIAGNOSTICS v_bk = ROW_COUNT;
  RETURN jsonb_build_object(
    'idempotency_deleted', v_idem, 'rate_limits_deleted', v_rl, 'otps_deleted', v_otp,
    'error_logs_deleted', v_err, 'tv_commands_deleted', v_cmd, 'bookings_expired', v_bk,
    'ran_at', now()
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.handover_shift_cash_atomic(bigint, bigint, text, boolean, bigint, integer, integer, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.handover_shift_cash_atomic(bigint, bigint, text, boolean, bigint, integer, integer, text, boolean) TO service_role;
REVOKE ALL ON FUNCTION public.record_member_play_activity_atomic(bigint, integer, integer, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_member_play_activity_atomic(bigint, integer, integer, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.cleanup_ephemeral_tables() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_ephemeral_tables() TO service_role;
