-- Migration: 20261227_shift_handover.sql
-- Purpose: Fixed/optional float guidance, atomic dual-count shift handover (A -> B with zero gap),
--          single-open-shift constraint, post-clock-out kas_fisik update, and server-side selisih discipline.
-- Note: Strictly additive & backwards-compatible with existing shifts (including active Shift #7).
--       NO forced default on float_standar (NULL = owner has not set a custom target; UI suggests min. Rp 200.000 receh).

BEGIN;

-- 1) Additive metadata columns on public.shifts
ALTER TABLE public.shifts
  ADD COLUMN IF NOT EXISTS prev_shift_id bigint REFERENCES public.shifts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS handover_to_user_id bigint REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS kas_fisik_counted_at timestamptz,
  ADD COLUMN IF NOT EXISTS kas_fisik_counted_by text,
  ADD COLUMN IF NOT EXISTS kas_awal_note text,
  ADD COLUMN IF NOT EXISTS handover_status text;

-- 2) Integrity constraints (safe for existing historical rows)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'shifts_nonneg_chk') THEN
    ALTER TABLE public.shifts ADD CONSTRAINT shifts_nonneg_chk CHECK (
      kas_awal >= 0
      AND (kas_fisik IS NULL OR kas_fisik >= 0)
      AND (kas_ditinggal IS NULL OR kas_ditinggal >= 0)
    );
  END IF;
END $$;

-- 3) Race-proof guard: strictly at most ONE open shift at a time
CREATE UNIQUE INDEX IF NOT EXISTS idx_shifts_single_open
  ON public.shifts ((status))
  WHERE status = 'buka';

CREATE INDEX IF NOT EXISTS idx_shifts_prev_shift_id
  ON public.shifts (prev_shift_id)
  WHERE prev_shift_id IS NOT NULL;

-- 4) Helper: compute authoritative shift drawer figures server-side
CREATE OR REPLACE FUNCTION public.compute_shift_cash_summary(p_shift_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sh public.shifts%ROWTYPE;
  v_st integer := 0;
  v_sq integer := 0;
  v_ft integer := 0;
  v_fq integer := 0;
  v_pl integer := 0;
  v_pr integer := 0;
  v_seh integer := 0;
BEGIN
  SELECT * INTO v_sh FROM public.shifts WHERE id = p_shift_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT
    COALESCE(SUM(CASE WHEN lower(pay_method) = 'tunai' THEN amount_paid ELSE 0 END), 0)::integer,
    COALESCE(SUM(CASE WHEN lower(pay_method) = 'qris' THEN amount_paid ELSE 0 END), 0)::integer
  INTO v_st, v_sq
  FROM public.transactions
  WHERE shift_id = p_shift_id
    AND is_void = false
    AND lower(pay_method) NOT IN ('free', 'poin');

  SELECT
    COALESCE(SUM(CASE WHEN lower(pay_method) = 'tunai' THEN total ELSE 0 END), 0)::integer,
    COALESCE(SUM(CASE WHEN lower(pay_method) = 'qris' THEN total ELSE 0 END), 0)::integer
  INTO v_ft, v_fq
  FROM public.pos_sales
  WHERE shift_id = p_shift_id
    AND lower(pay_method) NOT IN ('free', 'poin');

  SELECT
    COALESCE(SUM(CASE WHEN sumber = 'laci' THEN jumlah ELSE 0 END), 0)::integer,
    COALESCE(SUM(CASE WHEN sumber <> 'laci' THEN jumlah ELSE 0 END), 0)::integer
  INTO v_pl, v_pr
  FROM public.expenses
  WHERE shift_id = p_shift_id
    AND status = 'aktif';

  v_seh := COALESCE(v_sh.kas_awal, 0) + v_st + v_ft - v_pl;

  RETURN jsonb_build_object(
    'kas_awal', COALESCE(v_sh.kas_awal, 0),
    'sewa_tunai', v_st,
    'sewa_qris', v_sq,
    'fnb_tunai', v_ft,
    'fnb_qris', v_fq,
    'pengeluaran_laci', v_pl,
    'pengeluaran_rekening', v_pr,
    'kas_seharusnya', v_seh
  );
END;
$function$;

-- 5) Helper: read optional float_standar setting (NULL if owner has not configured one)
CREATE OR REPLACE FUNCTION public.get_float_standar()
RETURNS integer
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_raw text;
  v_val integer;
BEGIN
  SELECT value_json INTO v_raw FROM public.app_settings WHERE key = 'float_standar';
  IF v_raw IS NULL OR trim(v_raw) = '' OR lower(trim(v_raw)) = 'null' THEN
    RETURN NULL;
  END IF;
  BEGIN
    v_val := floor((v_raw::jsonb)::numeric)::integer;
    IF v_val <= 0 THEN RETURN NULL; END IF;
    RETURN LEAST(v_val, 50000000);
  EXCEPTION WHEN others THEN
    RETURN NULL;
  END;
END;
$function$;

-- 6) Atomic dual-count handover: close Shift A AND open Shift B in a single DB transaction (ZERO gap!)
CREATE OR REPLACE FUNCTION public.handover_shift_cash_atomic(
  p_shift_id bigint,
  p_actor_user_id bigint,
  p_actor_username text,
  p_is_owner boolean,
  p_next_user_id bigint,
  p_kas_fisik_joint integer,
  p_kas_ditinggal integer,
  p_catatan text DEFAULT NULL,
  p_joint_confirmed boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sh public.shifts%ROWTYPE;
  v_next public.users%ROWTYPE;
  v_sum jsonb;
  v_seh integer;
  v_sel integer;
  v_setoran integer;
  v_float integer;
  v_note text;
  v_now timestamptz := now();
  v_new_shift public.shifts%ROWTYPE;
  v_closed_shift public.shifts%ROWTYPE;
  v_risk integer := 0;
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

  v_sum := public.compute_shift_cash_summary(v_sh.id);
  v_seh := COALESCE((v_sum->>'kas_seharusnya')::integer, 0);
  v_sel := p_kas_fisik_joint - v_seh;
  v_setoran := p_kas_fisik_joint - p_kas_ditinggal;
  v_float := public.get_float_standar();
  v_note := NULLIF(left(trim(COALESCE(p_catatan, '')), 400), '');

  -- Keep blind-count discipline: reveal kas_seharusnya + selisih if note is missing
  IF v_sel <> 0 AND v_note IS NULL THEN
    RETURN jsonb_build_object(
      'ok', false, 'status', 422, 'code', 'note_required',
      'detail', format('Ada selisih %sRp %s (seharusnya Rp %s, fisik Rp %s). Mohon tulis keterangan singkat sebelum serah terima.',
        CASE WHEN v_sel > 0 THEN '+' ELSE '-' END,
        replace(to_char(abs(v_sel), 'FM999,999,999'), ',', '.'),
        replace(to_char(v_seh, 'FM999,999,999'), ',', '.'),
        replace(to_char(p_kas_fisik_joint, 'FM999,999,999'), ',', '.')
      ),
      'kas_seharusnya', v_seh,
      'selisih', v_sel,
      'kas_fisik', p_kas_fisik_joint
    );
  END IF;

  -- If owner explicitly set a custom float_standar and cash left is below it, require brief note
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

  -- Close Shift A
  UPDATE public.shifts SET
    status = 'tutup',
    closed_at = v_now,
    closed_by = p_actor_username,
    kas_fisik = p_kas_fisik_joint,
    kas_seharusnya = v_seh,
    selisih = v_sel,
    kas_ditinggal = p_kas_ditinggal,
    setoran = v_setoran,
    catatan = v_note,
    handover_to = v_next.username,
    handover_to_user_id = v_next.id,
    handover_at = v_now,
    handover_note = v_note,
    kas_fisik_counted_at = v_now,
    kas_fisik_counted_by = format('%s + %s', p_actor_username, v_next.username),
    handover_status = 'joint_handover'
  WHERE id = v_sh.id
  RETURNING * INTO v_closed_shift;

  -- Open Shift B immediately inside the exact same transaction (zero gap!)
  INSERT INTO public.shifts (
    opened_by, kas_awal, status, opened_at, prev_shift_id, kas_awal_note, handover_status
  ) VALUES (
    v_next.id, p_kas_ditinggal, 'buka', v_now, v_sh.id,
    CASE WHEN v_note IS NOT NULL THEN 'Serah terima bersama: ' || v_note ELSE format('Serah terima bersama dari %s (Shift #%s)', p_actor_username, v_sh.id) END,
    'active_from_handover'
  )
  RETURNING * INTO v_new_shift;

  IF v_sel <> 0 THEN
    v_risk := CASE WHEN abs(v_sel) >= 50000 THEN 15 WHEN abs(v_sel) >= 10000 THEN 8 ELSE 4 END;
  END IF;

  INSERT INTO public.audit_logs (actor, action, target, detail, risk_points)
  VALUES (
    p_actor_username,
    'shift_handover_cash',
    format('Shift #%s -> #%s', v_sh.id, v_new_shift.id),
    format('Serah terima ke %s | Fisik Rp%s | Seharusnya Rp%s | Selisih Rp%s | Ditinggal Rp%s | Setoran Rp%s%s',
      v_next.username, p_kas_fisik_joint, v_seh, v_sel, p_kas_ditinggal, v_setoran,
      CASE WHEN v_note IS NOT NULL THEN ' | ' || v_note ELSE '' END
    ),
    v_risk
  );

  IF v_float IS NOT NULL AND p_kas_ditinggal <> v_float THEN
    INSERT INTO public.audit_logs (actor, action, target, detail, risk_points)
    VALUES (
      p_actor_username,
      'kas_awal_off_float',
      format('Shift #%s', v_new_shift.id),
      format('Uang ditinggal Rp%s berbeda dari target Owner Rp%s%s', p_kas_ditinggal, v_float, CASE WHEN v_note IS NOT NULL THEN ' | ' || v_note ELSE '' END),
      0
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'closed_shift', to_jsonb(v_closed_shift),
    'opened_shift', to_jsonb(v_new_shift),
    'summary', v_sum,
    'next_cashier', jsonb_build_object('id', v_next.id, 'username', v_next.username, 'full_name', COALESCE(v_next.full_name, v_next.username)),
    'float_standar', v_float
  );
END;
$function$;

-- 7) Atomic delayed count after clock-out auto-close
CREATE OR REPLACE FUNCTION public.update_shift_kas_fisik_atomic(
  p_shift_id bigint,
  p_actor_user_id bigint,
  p_actor_username text,
  p_is_owner boolean,
  p_kas_fisik integer,
  p_kas_ditinggal integer DEFAULT NULL,
  p_catatan text DEFAULT NULL,
  p_window_minutes integer DEFAULT 120
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sh public.shifts%ROWTYPE;
  v_sum jsonb;
  v_seh integer;
  v_sel integer;
  v_dit integer;
  v_setoran integer;
  v_note text;
  v_merged_note text;
  v_age_min numeric;
  v_updated public.shifts%ROWTYPE;
  v_risk integer := 0;
BEGIN
  IF p_kas_fisik IS NULL OR p_kas_fisik < 0 OR p_kas_fisik > 200000000 THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'invalid_kas_fisik', 'detail', 'Nominal uang fisik tidak valid (minimal Rp 0).');
  END IF;

  SELECT * INTO v_sh FROM public.shifts WHERE id = p_shift_id FOR UPDATE;
  IF NOT FOUND OR v_sh.status <> 'tutup' THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'shift_not_closed', 'detail', 'Shift tertutup tidak ditemukan.');
  END IF;

  IF NOT COALESCE(p_is_owner, false) THEN
    IF v_sh.opened_by IS DISTINCT FROM p_actor_user_id AND COALESCE(v_sh.closed_by, '') <> p_actor_username THEN
      RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'forbidden', 'detail', 'Hanya kasir penutup shift ini atau Owner yang bisa mengisi kas fisik susulan.');
    END IF;
    v_age_min := extract(epoch FROM (now() - COALESCE(v_sh.closed_at, now()))) / 60.0;
    IF v_age_min > GREATEST(5, COALESCE(p_window_minutes, 120)) THEN
      RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'window_expired', 'detail', format('Batas waktu isi kas fisik susulan (%s menit) sudah lewat. Minta Owner untuk menginputnya.', COALESCE(p_window_minutes, 120)));
    END IF;
  END IF;

  v_sum := public.compute_shift_cash_summary(v_sh.id);
  v_seh := COALESCE((v_sum->>'kas_seharusnya')::integer, COALESCE(v_sh.kas_seharusnya, 0));
  v_sel := p_kas_fisik - v_seh;
  v_dit := COALESCE(p_kas_ditinggal, COALESCE(v_sh.kas_ditinggal, 0));
  IF v_dit < 0 OR v_dit > p_kas_fisik THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'invalid_ditinggal', 'detail', 'Uang ditinggal harus antara Rp 0 dan uang fisik yang dihitung.');
  END IF;
  v_setoran := p_kas_fisik - v_dit;
  v_note := NULLIF(left(trim(COALESCE(p_catatan, '')), 400), '');

  IF v_sel <> 0 AND v_note IS NULL THEN
    RETURN jsonb_build_object(
      'ok', false, 'status', 422, 'code', 'note_required',
      'detail', format('Ada selisih %sRp %s (seharusnya Rp %s, fisik Rp %s). Mohon tulis keterangan singkat.',
        CASE WHEN v_sel > 0 THEN '+' ELSE '-' END,
        replace(to_char(abs(v_sel), 'FM999,999,999'), ',', '.'),
        replace(to_char(v_seh, 'FM999,999,999'), ',', '.'),
        replace(to_char(p_kas_fisik, 'FM999,999,999'), ',', '.')
      ),
      'kas_seharusnya', v_seh,
      'selisih', v_sel,
      'kas_fisik', p_kas_fisik
    );
  END IF;

  v_merged_note := CASE
    WHEN v_note IS NULL THEN v_sh.catatan
    WHEN v_sh.catatan IS NULL OR trim(v_sh.catatan) = '' THEN v_note
    ELSE left(v_sh.catatan || ' | Hitung susulan: ' || v_note, 600)
  END;

  UPDATE public.shifts SET
    kas_fisik = p_kas_fisik,
    kas_seharusnya = v_seh,
    selisih = v_sel,
    kas_ditinggal = v_dit,
    setoran = v_setoran,
    catatan = v_merged_note,
    kas_fisik_counted_at = now(),
    kas_fisik_counted_by = p_actor_username,
    handover_status = 'post_counted'
  WHERE id = v_sh.id
  RETURNING * INTO v_updated;

  IF v_sel <> 0 THEN
    v_risk := CASE WHEN abs(v_sel) >= 50000 THEN 15 WHEN abs(v_sel) >= 10000 THEN 8 ELSE 4 END;
  END IF;

  INSERT INTO public.audit_logs (actor, action, target, detail, risk_points)
  VALUES (
    p_actor_username,
    'shift_kas_fisik_post',
    format('Shift #%s', v_sh.id),
    format('Kas fisik susulan Rp%s | Seharusnya Rp%s | Selisih Rp%s | Ditinggal Rp%s | Setoran Rp%s%s',
      p_kas_fisik, v_seh, v_sel, v_dit, v_setoran,
      CASE WHEN v_note IS NOT NULL THEN ' | ' || v_note ELSE '' END
    ),
    v_risk
  );

  RETURN jsonb_build_object(
    'ok', true,
    'shift', to_jsonb(v_updated),
    'summary', v_sum
  );
END;
$function$;

-- 8) Strict least-privilege execution grants
REVOKE ALL ON FUNCTION public.compute_shift_cash_summary(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_float_standar() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handover_shift_cash_atomic(bigint, bigint, text, boolean, bigint, integer, integer, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_shift_kas_fisik_atomic(bigint, bigint, text, boolean, integer, integer, text, integer) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.compute_shift_cash_summary(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_float_standar() TO service_role;
GRANT EXECUTE ON FUNCTION public.handover_shift_cash_atomic(bigint, bigint, text, boolean, bigint, integer, integer, text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_shift_kas_fisik_atomic(bigint, bigint, text, boolean, integer, integer, text, integer) TO service_role;

COMMIT;
