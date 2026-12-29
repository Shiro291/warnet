-- ArenaOS Wave 1+2 Complete Migration (2026-12-29)
-- 1. Tiered PS4/PS5 promo rules (2j: +30m + 1 Es Teh/Kopi, 4j: +1j + 1 Es Teh/Kopi + 1 Indomie, 6j: +2j + 2 Es Teh/Kopi + 1 Indomie)
-- 2. Branding store hours (09:00 - 02:00 WIB) & Google Maps URL
-- 3. Product stok_min for low-stock alerts, Member wa_remind_10m opt-in, pos_sales split columns
-- 4. compute_shift_cash_summary updated for topup_tunai/qris + split_tunai/qris
-- 5. topup_member_atomic RPC (prevents fake cash drawer surplus at Tutup Kas!)
-- 6. Owner alert thresholds in app_settings

ALTER TABLE public.vouchers ADD COLUMN IF NOT EXISTS bonus_items_json jsonb;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS stok_min integer DEFAULT 5;
ALTER TABLE public.app_branding ADD COLUMN IF NOT EXISTS maps_url text;
ALTER TABLE public.app_branding ADD COLUMN IF NOT EXISTS open_hours text;
ALTER TABLE public.members ADD COLUMN IF NOT EXISTS wa_remind_10m boolean NOT NULL DEFAULT false;
ALTER TABLE public.transactions ALTER COLUMN pc_id DROP NOT NULL;
ALTER TABLE public.pos_sales ADD COLUMN IF NOT EXISTS split_tunai integer;
ALTER TABLE public.pos_sales ADD COLUMN IF NOT EXISTS split_qris integer;

UPDATE public.app_branding
SET maps_url = 'https://maps.app.goo.gl/UjKERS8pBp5UwzxC6',
    open_hours = '09:00 - 02:00 WIB',
    updated_at = now()
WHERE id = 1;

INSERT INTO public.app_settings (key, value_json, updated_at) VALUES
  ('owner_alert_selisih_rp', '20000', now()),
  ('owner_alert_low_stock', '5', now()),
  ('referral_bonus_points', '1000', now())
ON CONFLICT (key) DO NOTHING;

-- Tiered PS4/PS5 Auto-Promos (valid s/d 5 Jan 2027 23:59:59 WIB)
-- Priority ASC + stackable=false guarantees only the HIGHEST matching tier applies (6j overrides 4j & 2j cleanly!).
UPDATE public.vouchers
SET nama = 'Main 2 Jam Gratis 30 Menit + Es Teh/Kopi',
    min_minutes = 120,
    bonus_minutes = 30,
    kelipatan = false,
    stackable = false,
    priority = 30,
    device_filter = 'ps4,ps5',
    auto_apply = true,
    is_active = true,
    expires_at = '2027-01-05T16:59:59+00:00',
    bonus_items_json = '[{"kind":"drink_choice","label":"Es Teh / Kopi","qty":1,"default_product_id":31,"options":[{"id":31,"nama":"Es Teh Manis M"},{"id":34,"nama":"Kapal Api Spesial Mix"},{"id":36,"nama":"Indocafe / Kopi Susu"}]}]'::jsonb,
    updated_at = now()
WHERE upper(kode) = 'PROMO2J30M';

INSERT INTO public.vouchers (kode, nama, jenis, nilai, kuota, terpakai, min_transaksi, min_minutes, bonus_minutes, bonus_product_id, bonus_product_qty, kelipatan, stackable, priority, device_filter, auto_apply, is_active, expires_at, bonus_items_json, updated_at)
VALUES (
  'PROMO4J1J',
  'Main 4 Jam Gratis 1 Jam + Es Teh/Kopi & Indomie',
  'bonus_menit', 0, 0, 0, 0,
  240, 60, 24, 1,
  false, false, 20, 'ps4,ps5', true, true,
  '2027-01-05T16:59:59+00:00',
  '[{"kind":"drink_choice","label":"Es Teh / Kopi","qty":1,"default_product_id":31,"options":[{"id":31,"nama":"Es Teh Manis M"},{"id":34,"nama":"Kapal Api Spesial Mix"},{"id":36,"nama":"Indocafe / Kopi Susu"}]},{"kind":"fixed","label":"Indomie (Mie Instan)","qty":1,"product_id":24,"nama":"Mie Instan"}]'::jsonb,
  now()
)
ON CONFLICT (kode) DO UPDATE SET
  nama = EXCLUDED.nama, min_minutes = EXCLUDED.min_minutes, bonus_minutes = EXCLUDED.bonus_minutes,
  bonus_product_id = EXCLUDED.bonus_product_id, bonus_product_qty = EXCLUDED.bonus_product_qty,
  kelipatan = EXCLUDED.kelipatan, stackable = EXCLUDED.stackable, priority = EXCLUDED.priority,
  device_filter = EXCLUDED.device_filter, auto_apply = EXCLUDED.auto_apply, is_active = EXCLUDED.is_active,
  expires_at = EXCLUDED.expires_at, bonus_items_json = EXCLUDED.bonus_items_json, updated_at = now();

INSERT INTO public.vouchers (kode, nama, jenis, nilai, kuota, terpakai, min_transaksi, min_minutes, bonus_minutes, bonus_product_id, bonus_product_qty, kelipatan, stackable, priority, device_filter, auto_apply, is_active, expires_at, bonus_items_json, updated_at)
VALUES (
  'PROMO6J2J',
  'Main 6 Jam Gratis 2 Jam + 2 Es Teh/Kopi & Indomie',
  'bonus_menit', 0, 0, 0, 0,
  360, 120, 24, 1,
  false, false, 10, 'ps4,ps5', true, true,
  '2027-01-05T16:59:59+00:00',
  '[{"kind":"drink_choice","label":"Es Teh / Kopi","qty":2,"default_product_id":31,"options":[{"id":31,"nama":"Es Teh Manis M"},{"id":34,"nama":"Kapal Api Spesial Mix"},{"id":36,"nama":"Indocafe / Kopi Susu"}]},{"kind":"fixed","label":"Indomie (Mie Instan)","qty":1,"product_id":24,"nama":"Mie Instan"}]'::jsonb,
  now()
)
ON CONFLICT (kode) DO UPDATE SET
  nama = EXCLUDED.nama, min_minutes = EXCLUDED.min_minutes, bonus_minutes = EXCLUDED.bonus_minutes,
  bonus_product_id = EXCLUDED.bonus_product_id, bonus_product_qty = EXCLUDED.bonus_product_qty,
  kelipatan = EXCLUDED.kelipatan, stackable = EXCLUDED.stackable, priority = EXCLUDED.priority,
  device_filter = EXCLUDED.device_filter, auto_apply = EXCLUDED.auto_apply, is_active = EXCLUDED.is_active,
  expires_at = EXCLUDED.expires_at, bonus_items_json = EXCLUDED.bonus_items_json, updated_at = now();

-- Shift cash summary with separate topup_tunai/topup_qris + split payment support
CREATE OR REPLACE FUNCTION public.compute_shift_cash_summary(p_shift_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sh public.shifts%ROWTYPE;
  v_st integer := 0; v_sq integer := 0;
  v_tt integer := 0; v_tq integer := 0;
  v_ft integer := 0; v_fq integer := 0;
  v_pl integer := 0; v_pr integer := 0;
BEGIN
  SELECT * INTO v_sh FROM public.shifts WHERE id = p_shift_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT
    COALESCE(SUM(CASE
      WHEN lower(pay_method) = 'tunai' THEN amount_paid
      WHEN lower(pay_method) = 'split' THEN COALESCE(split_tunai, 0)
      ELSE 0 END), 0)::integer,
    COALESCE(SUM(CASE
      WHEN lower(pay_method) = 'qris' THEN amount_paid
      WHEN lower(pay_method) = 'split' THEN COALESCE(split_qris, 0)
      ELSE 0 END), 0)::integer
  INTO v_st, v_sq FROM public.transactions
  WHERE shift_id = p_shift_id AND is_void = false AND kind <> 'topup' AND lower(pay_method) NOT IN ('free', 'poin');

  SELECT
    COALESCE(SUM(CASE WHEN lower(pay_method) = 'tunai' THEN amount_paid ELSE 0 END), 0)::integer,
    COALESCE(SUM(CASE WHEN lower(pay_method) = 'qris' THEN amount_paid ELSE 0 END), 0)::integer
  INTO v_tt, v_tq FROM public.transactions
  WHERE shift_id = p_shift_id AND is_void = false AND kind = 'topup';

  SELECT
    COALESCE(SUM(CASE
      WHEN lower(pay_method) = 'tunai' THEN total
      WHEN lower(pay_method) = 'split' THEN COALESCE(split_tunai, 0)
      ELSE 0 END), 0)::integer,
    COALESCE(SUM(CASE
      WHEN lower(pay_method) = 'qris' THEN total
      WHEN lower(pay_method) = 'split' THEN COALESCE(split_qris, 0)
      ELSE 0 END), 0)::integer
  INTO v_ft, v_fq FROM public.pos_sales
  WHERE shift_id = p_shift_id AND lower(pay_method) NOT IN ('free', 'poin');

  SELECT
    COALESCE(SUM(CASE WHEN sumber = 'laci' THEN jumlah ELSE 0 END), 0)::integer,
    COALESCE(SUM(CASE WHEN sumber <> 'laci' THEN jumlah ELSE 0 END), 0)::integer
  INTO v_pl, v_pr FROM public.expenses
  WHERE shift_id = p_shift_id AND status = 'aktif';

  RETURN jsonb_build_object(
    'kas_awal', COALESCE(v_sh.kas_awal, 0),
    'sewa_tunai', v_st, 'sewa_qris', v_sq,
    'topup_tunai', v_tt, 'topup_qris', v_tq,
    'fnb_tunai', v_ft, 'fnb_qris', v_fq,
    'pengeluaran_laci', v_pl, 'pengeluaran_rekening', v_pr,
    'kas_seharusnya', COALESCE(v_sh.kas_awal, 0) + v_st + v_ft + v_tt - v_pl
  );
END;
$function$;

-- Atomic Member Saldo Top-up tied to Shift & Cash Drawer (O1)
CREATE OR REPLACE FUNCTION public.topup_member_atomic(
  p_member_id bigint,
  p_amount integer,
  p_pay_method text,
  p_cashier text,
  p_shift_id bigint,
  p_receipt_token text,
  p_note text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_m public.members%ROWTYPE;
  v_pay text := lower(COALESCE(NULLIF(trim(p_pay_method), ''), 'tunai'));
  v_new_saldo integer;
  v_tx_id bigint;
  v_note text := NULLIF(left(trim(COALESCE(p_note, '')), 180), '');
BEGIN
  IF p_amount IS NULL OR p_amount < 100 OR p_amount > 50000000 THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'invalid_amount', 'detail', 'Nominal top-up Rp 100 - Rp 50.000.000.');
  END IF;
  IF v_pay NOT IN ('tunai', 'qris', 'transfer') THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'invalid_pay_method', 'detail', 'Metode top-up harus tunai, qris, atau transfer.');
  END IF;
  IF v_pay = 'tunai' AND p_shift_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'shift_required', 'detail', 'Buka shift terlebih dahulu sebelum menerima top-up tunai.');
  END IF;

  SELECT * INTO v_m FROM public.members WHERE id = p_member_id AND is_active = true FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'member_not_found', 'detail', 'Member tidak ditemukan.');
  END IF;

  v_new_saldo := COALESCE(v_m.saldo, 0) + p_amount;
  UPDATE public.members SET saldo = v_new_saldo, updated_at = now() WHERE id = v_m.id;

  INSERT INTO public.member_mutasi (member_id, jenis, jumlah, saldo_akhir, keterangan, created_by)
  VALUES (v_m.id, 'topup', p_amount, v_new_saldo, format('Top-up saldo kasir (%s)%s', upper(v_pay), CASE WHEN v_note IS NOT NULL THEN ' · ' || v_note ELSE '' END), left(COALESCE(p_cashier, 'kasir'), 64));

  INSERT INTO public.transactions (pc_name, kind, category, tier, price_per_hour, duration_minutes, amount_paid, pay_method, shift_id, cashier, note, member_id, receipt_token)
  VALUES ('Top-up Saldo', 'topup', 'topup', 'Saldo Member', 0, 0, p_amount, v_pay, p_shift_id, left(COALESCE(p_cashier, 'kasir'), 64), COALESCE(v_note, format('Top-up %s', v_m.kode)), v_m.id, p_receipt_token)
  RETURNING id INTO v_tx_id;

  RETURN jsonb_build_object('ok', true, 'saldo', v_new_saldo, 'tx_id', v_tx_id, 'pay_method', v_pay, 'member_name', v_m.nama, 'member_kode', v_m.kode);
END;
$function$;

REVOKE ALL ON FUNCTION public.compute_shift_cash_summary(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compute_shift_cash_summary(bigint) TO service_role;
REVOKE ALL ON FUNCTION public.topup_member_atomic(bigint, integer, text, text, bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.topup_member_atomic(bigint, integer, text, text, bigint, text, text) TO service_role;
