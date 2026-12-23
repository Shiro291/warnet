"""Session lifecycle: start (unlock), add time, end (lock), force lock, shutdown."""
from __future__ import annotations

import logging
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..errors import AppError
from ..models import (
    PAY_SALDO,
    PAY_SAVED_MINUTES,
    PAY_TUNAI,
    SESSION_ACTIVE,
    SESSION_ENDED,
    STATUS_IN_USE,
    Accessory,
    Member,
    MemberMutasi,
    PC,
    Session,
    SessionAccessory,
    Transaction,
    User,
    Voucher,
    utcnow,
)
from ..security import verify_password
from ..serializers import pc_to_dict, session_to_dict, transaction_to_dict
from . import audit as audit_service
from . import pcs as pc_service
from . import plugs as plug_service
from . import pricing
from . import shifts as shift_service

log = logging.getLogger("warnet.sessions")


def _new_transaction(
    *,
    session: Session | None,
    pc: PC,
    kind: str,
    tier_name: str,
    price_per_hour: int,
    start_time: datetime,
    end_time: datetime,
    minutes: int,
    amount: int,
    note: str | None,
    user: User | None,
    shift_id: int | None = None,
    pay_method: str = PAY_TUNAI,
    discount_amount: int = 0,
    voucher_code: str | None = None,
    member_id: int | None = None,
    split_tunai: int = 0,
    split_qris: int = 0,
    split_transfer: int = 0,
    split_saldo: int = 0,
    category: str | None = None,
) -> Transaction:
    cat = category or ("rental_ps" if pc.device_type in ("ps", "tv") else "rental_pc")
    return Transaction(
        pc_id=pc.id,
        pc_name=pc.name,
        session_id=session.id if session else None,
        kind=kind,
        tier=tier_name,
        price_per_hour=price_per_hour,
        start_time=start_time,
        end_time=end_time,
        duration_minutes=minutes,
        amount_paid=amount,
        pay_method=pay_method,
        shift_id=shift_id,
        sold_at=utcnow(),
        cashier=user.username if user else None,
        note=note,
        discount_amount=discount_amount,
        voucher_code=voucher_code,
        member_id=member_id,
        split_tunai=split_tunai,
        split_qris=split_qris,
        split_transfer=split_transfer,
        split_saldo=split_saldo,
        category=cat,
    )


def _finish(session: Session, pc: PC, now: datetime, reason: str, ended_at: datetime | None = None) -> None:
    """Close a session and clear the PC pointer (caller commits)."""
    session.status = SESSION_ENDED
    session.ended_at = ended_at or now
    session.end_reason = reason
    if pc.current_session_id == session.id:
        pc.current_session = None
    pc.status = pc_service.derive_status(pc, now)


async def _verify_supervisor_pin(db: AsyncSession, pin: str | None, user: User) -> bool:
    if user.role in ("developer", "owner", "admin", "supervisor"):
        return True
    if not pin:
        return False
    supervisors = (
        await db.scalars(select(User).where(User.is_active.is_(True), User.pin_hash.is_not(None)))
    ).all()
    return any(s.role in ("developer", "owner", "admin", "supervisor") and s.pin_hash and verify_password(pin, s.pin_hash) for s in supervisors)


async def start_session(
    db: AsyncSession,
    pc_id: int,
    tier_id: int | None,
    minutes: int,
    note: str | None,
    user: User,
    pay_method: str = PAY_TUNAI,
    *,
    is_open_billing: bool = False,
    member_id: int | None = None,
    use_saved_minutes: int = 0,
    voucher_code: str | None = None,
    discount_amount: int = 0,
    discount_reason: str | None = None,
    supervisor_pin: str | None = None,
    hdmi_label: str | None = None,
    split_tunai: int = 0,
    split_qris: int = 0,
    split_transfer: int = 0,
    split_saldo: int = 0,
) -> dict:
    """Sell `minutes` (or start open billing) on a unit, unlock it and write the ledger row."""
    if not is_open_billing and not (use_saved_minutes > 0 and minutes == 0):
        minutes = pricing.validate_minutes(minutes)
    now = utcnow()
    pc = await pc_service.load_pc(db, pc_id)
    if pc.is_hidden:
        raise AppError(409, "pc_hidden", f"{pc.name} is archived and cannot start a session.")
    if not pc_service.is_agent_unit(pc) and not pc_service.is_online(pc, now):
        raise AppError(409, "pc_offline", f"{pc.name} is offline and cannot be unlocked.")
    if pc_service.effective_session(pc, now) is not None:
        raise AppError(409, "already_in_session", f"{pc.name} already has an active session.")

    tier = await pricing.get_tier(db, tier_id) if tier_id is not None else None
    tier_name = tier.tier_name if tier else "Free"
    price_per_hour = tier.price_per_hour if tier else 0
    kind = "open" if is_open_billing else ("saved_minutes" if (minutes == 0 and use_saved_minutes > 0) else ("sale" if tier else "free"))

    member: Member | None = None
    if member_id is not None:
        member = await db.get(Member, member_id)
        if member is None or not member.is_active:
            raise AppError(404, "member_not_found", "Member tidak ditemukan atau nonaktif.")

    bonus_mins = 0
    total_discount = max(0, int(discount_amount or 0))
    gross_amount = 0 if (is_open_billing or minutes == 0) else pricing.compute_price(price_per_hour, minutes)

    # Saved minutes from member (Rp0 for those minutes)
    if use_saved_minutes > 0:
        if member is None:
            raise AppError(422, "member_required", "Pilih member untuk memakai simpanan sisa waktu.")
        if member.saved_minutes < use_saved_minutes:
            raise AppError(409, "saved_minutes_insufficient", f"Sisa waktu member hanya {member.saved_minutes} menit.")
        if member.saved_minutes_expires_at and member.saved_minutes_expires_at < now:
            raise AppError(409, "saved_minutes_expired", "Simpanan sisa waktu member sudah kedaluwarsa.")
        member.saved_minutes -= use_saved_minutes
        bonus_mins += use_saved_minutes
        db.add(MemberMutasi(
            member_id=member.id, jenis="pakai_waktu", jumlah=-use_saved_minutes,
            saldo_akhir=member.saldo, keterangan=f"Pakai {use_saved_minutes}m di {pc.name}", created_by=user.username,
        ))

    # Member tier auto-discount
    if member and member.discount_pct > 0 and gross_amount > 0 and total_discount == 0:
        total_discount = round(gross_amount * member.discount_pct / 100)

    # Voucher code
    v_code = (voucher_code or "").strip().upper() or None
    if v_code:
        v = (await db.scalars(select(Voucher).where(Voucher.kode == v_code).limit(1))).first()
        if v is None or not v.is_active:
            raise AppError(404, "voucher_invalid", f"Voucher '{v_code}' tidak ditemukan atau nonaktif.")
        if v.expires_at and v.expires_at < now:
            raise AppError(409, "voucher_expired", "Voucher sudah kedaluwarsa.")
        if v.kuota is not None and v.terpakai >= v.kuota:
            raise AppError(409, "voucher_exhausted", "Kuota voucher sudah habis.")
        if gross_amount < v.min_transaksi:
            raise AppError(409, "voucher_min", f"Minimal transaksi voucher Rp{v.min_transaksi:,}.")
        if v.jenis == "persen":
            total_discount += round(gross_amount * v.nilai / 100)
        elif v.jenis == "nominal":
            total_discount += v.nilai
        elif v.jenis == "gratis_menit":
            bonus_mins += v.nilai
        v.terpakai += 1

    # Supervisor PIN check for large manual discounts
    if discount_amount > 0 and gross_amount > 0:
        threshold_pct = int(await audit_service.get_setting(db, "discount_pin_threshold_pct", 15))
        if (discount_amount * 100 / gross_amount) > threshold_pct:
            if not await _verify_supervisor_pin(db, supervisor_pin, user):
                raise AppError(403, "pin_required", f"Diskon di atas {threshold_pct}% memerlukan PIN supervisor/admin.")

    amount = max(0, gross_amount - total_discount)

    # Member saldo payment
    saldo_needed = split_saldo if (split_saldo > 0) else (amount if pay_method == PAY_SALDO else 0)
    if saldo_needed > 0:
        if member is None:
            raise AppError(422, "member_required", "Pilih member untuk pembayaran saldo.")
        if member.saldo < saldo_needed:
            raise AppError(409, "saldo_insufficient", f"Saldo member kurang (tersisa Rp{member.saldo:,}).")
        member.saldo -= saldo_needed
        db.add(MemberMutasi(
            member_id=member.id, jenis="pakai_saldo", jumlah=-saldo_needed,
            saldo_akhir=member.saldo, keterangan=f"Bayar sesi {pc.name}", created_by=user.username,
        ))
    if member and amount > 0:
        member.poin += max(1, amount // 10000)
        member.stamp += 1

    total_minutes = (0 if is_open_billing else minutes) + bonus_mins
    expires_at = (now + timedelta(days=1)) if is_open_billing else (now + timedelta(minutes=total_minutes))
    shift = await shift_service.get_active_shift(db)

    session = Session(
        pc_id=pc.id,
        tier_id=tier.id if tier else None,
        tier_name=tier_name,
        status=SESSION_ACTIVE,
        started_at=now,
        expires_at=expires_at,
        minutes_purchased=0 if is_open_billing else minutes,
        total_paid=amount,
        created_by=user.id,
        cashier=user.username,
        is_open_billing=is_open_billing,
        bonus_seconds=bonus_mins * 60,
        member_id=member.id if member else None,
        discount_amount=total_discount,
        discount_reason=discount_reason,
        voucher_code=v_code,
        hdmi_label=hdmi_label or pc.active_hdmi,
    )
    db.add(session)
    await db.flush()
    transaction = _new_transaction(
        session=session, pc=pc, kind=kind, tier_name=tier_name, price_per_hour=price_per_hour,
        start_time=now, end_time=expires_at, minutes=total_minutes, amount=amount, note=note, user=user,
        shift_id=shift.id if shift else None, pay_method=pay_method,
        discount_amount=total_discount, voucher_code=v_code,
        member_id=member.id if member else None,
        split_tunai=split_tunai, split_qris=split_qris, split_transfer=split_transfer, split_saldo=split_saldo,
    )
    db.add(transaction)
    if total_discount > 0:
        await audit_service.record_audit(
            db, actor=user.username, action="session_discount", target=pc.name,
            detail=f"Diskon Rp{total_discount:,} ({discount_reason or v_code or 'member'})",
            risk_points=5 if discount_amount > 0 else 0,
        )
    await db.flush()
    pc.cleaning_until = None
    pc.current_session = session
    pc.status = STATUS_IN_USE
    await db.commit()

    command = {"type": "session_start", "session": session_to_dict(session, now)}
    if not pc_service.is_agent_unit(pc):
        # ps/tv: no agent to confirm the unlock — the session stands on the ledger alone.
        await pc_service.record_event(
            pc.id, "session_started", {"session": session.id, "tier": tier_name, "minutes": minutes, "amount": amount, "device_type": pc.device_type}
        )
        # a unit on a smart plug gets its power back the moment time is sold
        await plug_service.handle_power_for_session(pc, session_active=True)
        await pc_service.broadcast_message(
            {"type": "transaction", "event": "created", "transaction": transaction_to_dict(transaction)}
        )
        await pc_service.broadcast_message({"type": "session", "event": "started", "session": session_to_dict(session)})
        await pc_service.broadcast_pc(pc)
        return {
            "session": session_to_dict(session),
            "transaction": transaction_to_dict(transaction),
            "agent_state": None,
        }
    try:
        reply = await pc_service.call_agent(pc, command)
    except AppError as exc:
        # The agent did not confirm: undo the sale and let the admin retry.
        session.status = SESSION_ENDED
        session.ended_at = utcnow()
        session.end_reason = "start_failed"
        pc.current_session = None
        pc.status = pc_service.derive_status(pc)
        await db.delete(transaction)
        await db.commit()
        await pc_service.record_event(pc.id, "session_start_failed", {"error": exc.code, "message": exc.message})
        await pc_service.broadcast_pc(pc)
        raise AppError(exc.status_code, exc.code, f"{pc.name} did not confirm the unlock - nothing was charged. {exc.message}")

    pc_service.apply_agent_state(pc, reply.get("state"), now)
    await db.commit()
    await pc_service.record_event(
        pc.id, "session_started", {"session": session.id, "tier": tier_name, "minutes": minutes, "amount": amount}
    )
    await pc_service.broadcast_message(
        {"type": "transaction", "event": "created", "transaction": transaction_to_dict(transaction)}
    )
    await pc_service.broadcast_message({"type": "session", "event": "started", "session": session_to_dict(session)})
    await pc_service.broadcast_pc(pc)
    return {
        "session": session_to_dict(session),
        "transaction": transaction_to_dict(transaction),
        "agent_state": reply.get("state"),
    }


async def extend_session(
    db: AsyncSession, session_id: int, minutes: int, tier_id: int | None, note: str | None, user: User,
    pay_method: str = PAY_TUNAI,
) -> dict:
    """Add time to the running session; the new expiry is pushed to the agent."""
    minutes = pricing.validate_minutes(minutes)
    now = utcnow()
    session, pc = await pc_service.load_session_with_pc(db, session_id)
    if session.status != SESSION_ACTIVE or pc.current_session_id != session.id or session.expires_at <= now:
        raise AppError(409, "session_not_active", "This session has already ended - start a new one instead.")

    tier = await pricing.get_tier(db, tier_id) if tier_id is not None else (
        await pricing.get_tier(db, session.tier_id, active_only=False) if session.tier_id else None
    )
    tier_name = tier.tier_name if tier else (session.tier_name or "Free")
    price_per_hour = tier.price_per_hour if tier else 0
    amount = 0 if pay_method == PAY_SAVED_MINUTES else pricing.compute_price(price_per_hour, minutes)
    old_expiry = session.expires_at
    session.expires_at = old_expiry + timedelta(minutes=minutes)
    session.minutes_added += minutes
    session.total_paid += amount
    shift = await shift_service.get_active_shift(db)
    transaction = _new_transaction(
        session=session, pc=pc, kind="saved_minutes" if pay_method == PAY_SAVED_MINUTES else "add_time",
        tier_name=tier_name, price_per_hour=price_per_hour,
        start_time=old_expiry, end_time=session.expires_at, minutes=minutes, amount=amount, note=note, user=user,
        shift_id=shift.id if shift else None, pay_method=pay_method,
    )
    db.add(transaction)
    await db.flush()
    pc.status = pc_service.derive_status(pc, now)
    await db.commit()

    # The sale is final. If the agent is unreachable the dashboard is warned and
    # the new expiry is delivered on the next heartbeat/reconnect (state sync).
    delivered = await pc_service.notify_agent(
        pc, {"type": "session_extend", "session": session_to_dict(session), "added_minutes": minutes}
    )
    await pc_service.record_event(
        pc.id, "time_added", {"session": session.id, "minutes": minutes, "amount": amount, "delivered": delivered}
    )
    if not delivered:
        await pc_service.record_event(pc.id, "command_pending", {"command": "session_extend", "session": session.id})
    await pc_service.broadcast_message(
        {"type": "transaction", "event": "created", "transaction": transaction_to_dict(transaction)}
    )
    await pc_service.broadcast_message({"type": "session", "event": "extended", "session": session_to_dict(session)})
    await pc_service.broadcast_pc(pc)
    return {
        "session": session_to_dict(session),
        "transaction": transaction_to_dict(transaction),
        "delivered": delivered,
    }


async def end_session(
    db: AsyncSession,
    session_id: int,
    reason: str,
    user: User | None = None,
    *,
    pay_method: str = PAY_TUNAI,
    discount_amount: int = 0,
    discount_reason: str | None = None,
) -> dict:
    """Close the session now (admin lock, open-billing checkout, or expiry) and tell the agent to lock."""
    now = utcnow()
    session, pc = await pc_service.load_session_with_pc(db, session_id)
    if session.status != SESSION_ACTIVE:
        raise AppError(409, "session_not_active", "This session has already ended.")

    billed_tx: Transaction | None = None
    if session.is_open_billing:
        active_sec = max(
            0,
            int(((session.paused_at or now) - session.started_at).total_seconds())
            - (session.paused_total_seconds or 0),
        )
        elapsed_min = max(1, (active_sec + 59) // 60)
        block_m = int(await audit_service.get_setting(db, "open_billing_block_minutes", 15))
        min_m = int(await audit_service.get_setting(db, "open_billing_min_minutes", 30))
        grace_m = int(await audit_service.get_setting(db, "open_billing_grace_minutes", 5))
        rounding = int(await audit_service.get_setting(db, "open_billing_rounding", 500))
        if elapsed_min <= grace_m:
            billable_min = min_m
        else:
            effective = max(min_m, elapsed_min)
            billable_min = ((effective + block_m - 1) // block_m) * block_m if block_m > 1 else effective
        tier = await pricing.get_tier(db, session.tier_id, active_only=False) if session.tier_id else None
        pph = tier.price_per_hour if tier else 0
        raw_amount = pricing.compute_price(pph, billable_min)
        if rounding > 1 and raw_amount > 0:
            raw_amount = ((raw_amount + rounding - 1) // rounding) * rounding
        final_amount = max(0, raw_amount - max(0, discount_amount))
        session.minutes_purchased = billable_min
        session.total_paid += final_amount
        session.discount_amount += max(0, discount_amount)
        if discount_reason:
            session.discount_reason = discount_reason
        shift = await shift_service.get_active_shift(db)
        billed_tx = _new_transaction(
            session=session, pc=pc, kind="open_checkout", tier_name=session.tier_name or "Open",
            price_per_hour=pph, start_time=session.started_at, end_time=now,
            minutes=billable_min, amount=final_amount, note=f"Open billing ({elapsed_min}m -> {billable_min}m)",
            user=user, shift_id=shift.id if shift else None, pay_method=pay_method,
            discount_amount=max(0, discount_amount), member_id=session.member_id,
        )
        db.add(billed_tx)

    clean_mins = int(await audit_service.get_setting(db, "cleaning_minutes", 0) or 0)
    if clean_mins > 0:
        pc.cleaning_until = now + timedelta(minutes=clean_mins)

    _finish(session, pc, now, reason)
    await db.commit()

    delivered = await pc_service.notify_agent(
        pc, {"type": "session_end", "session_id": session.id, "reason": reason}
    ) if pc_service.is_agent_unit(pc) else False
    if not pc_service.is_agent_unit(pc) and pc.plug_url:
        await plug_service.handle_power_for_session(pc, session_active=False)
    await pc_service.record_event(
        pc.id, "session_ended", {"session": session.id, "reason": reason, "delivered": delivered}
    )
    if billed_tx is not None:
        await pc_service.broadcast_message(
            {"type": "transaction", "event": "created", "transaction": transaction_to_dict(billed_tx)}
        )
    await pc_service.broadcast_message(
        {"type": "session", "event": "ended", "reason": reason, "session": session_to_dict(session, now)}
    )
    await pc_service.broadcast_pc(pc, now)
    return {
        "session": session_to_dict(session, now),
        "transaction": transaction_to_dict(billed_tx) if billed_tx else None,
        "delivered": delivered,
    }


async def pause_session(db: AsyncSession, session_id: int, user: User) -> dict:
    now = utcnow()
    session, pc = await pc_service.load_session_with_pc(db, session_id)
    if session.status != SESSION_ACTIVE:
        raise AppError(409, "session_not_active", "Sesi sudah selesai.")
    if session.paused_at is not None:
        raise AppError(409, "already_paused", "Sesi sudah dalam status pause.")
    session.paused_at = now
    await audit_service.record_audit(db, actor=user.username, action="session_pause", target=pc.name)
    await db.commit()
    await pc_service.broadcast_pc(pc, now)
    return {"session": session_to_dict(session, now)}


async def resume_session(db: AsyncSession, session_id: int, user: User) -> dict:
    now = utcnow()
    session, pc = await pc_service.load_session_with_pc(db, session_id)
    if session.status != SESSION_ACTIVE or session.paused_at is None:
        raise AppError(409, "not_paused", "Sesi tidak sedang di-pause.")
    paused_sec = max(0, int((now - session.paused_at).total_seconds()))
    session.paused_total_seconds += paused_sec
    session.expires_at = session.expires_at + timedelta(seconds=paused_sec)
    session.paused_at = None
    await audit_service.record_audit(
        db, actor=user.username, action="session_resume", target=pc.name, detail=f"Pause {paused_sec}s"
    )
    await db.commit()
    await pc_service.notify_agent(pc, {"type": "session_extend", "session": session_to_dict(session, now)})
    await pc_service.broadcast_pc(pc, now)
    return {"session": session_to_dict(session, now)}


async def reduce_time(
    db: AsyncSession, session_id: int, minutes: int, reason: str | None, user: User
) -> dict:
    now = utcnow()
    session, pc = await pc_service.load_session_with_pc(db, session_id)
    if session.status != SESSION_ACTIVE or session.is_open_billing:
        raise AppError(409, "cannot_reduce", "Kurangi waktu hanya berlaku untuk sesi paket aktif.")
    remaining_min = max(0, int((session.expires_at - (session.paused_at or now)).total_seconds()) // 60)
    if minutes >= remaining_min:
        raise AppError(422, "too_much_reduce", f"Sisa waktu hanya {remaining_min} menit; akhiri sesi jika ingin selesai.")
    tier = await pricing.get_tier(db, session.tier_id, active_only=False) if session.tier_id else None
    pph = tier.price_per_hour if tier else 0
    refund = pricing.compute_price(pph, minutes)
    session.expires_at = session.expires_at - timedelta(minutes=minutes)
    session.minutes_added -= minutes
    session.total_paid = max(0, session.total_paid - refund)
    shift = await shift_service.get_active_shift(db)
    tx = _new_transaction(
        session=session, pc=pc, kind="refund", tier_name=session.tier_name or "Standard",
        price_per_hour=pph, start_time=now, end_time=session.expires_at,
        minutes=-minutes, amount=-refund, note=reason or f"Kurangi waktu {minutes}m",
        user=user, shift_id=shift.id if shift else None, pay_method=PAY_TUNAI,
    )
    db.add(tx)
    await audit_service.record_audit(
        db, actor=user.username, action="session_reduce_time", target=pc.name,
        detail=f"-{minutes}m, refund Rp{refund:,} ({reason or '-'})", risk_points=8,
    )
    await db.commit()
    await pc_service.notify_agent(pc, {"type": "session_extend", "session": session_to_dict(session, now)})
    await pc_service.broadcast_message({"type": "transaction", "event": "created", "transaction": transaction_to_dict(tx)})
    await pc_service.broadcast_pc(pc, now)
    return {"session": session_to_dict(session, now), "transaction": transaction_to_dict(tx)}


async def bonus_time(
    db: AsyncSession, session_id: int, minutes: int, reason: str | None, user: User
) -> dict:
    now = utcnow()
    session, pc = await pc_service.load_session_with_pc(db, session_id)
    if session.status != SESSION_ACTIVE or session.is_open_billing:
        raise AppError(409, "cannot_bonus", "Bonus waktu hanya untuk sesi paket aktif.")
    session.expires_at = session.expires_at + timedelta(minutes=minutes)
    session.bonus_seconds += minutes * 60
    await audit_service.record_audit(
        db, actor=user.username, action="session_bonus_time", target=pc.name,
        detail=f"+{minutes}m gratis ({reason or '-'})", risk_points=10,
    )
    await db.commit()
    await pc_service.notify_agent(pc, {"type": "session_extend", "session": session_to_dict(session, now)})
    await pc_service.broadcast_pc(pc, now)
    return {"session": session_to_dict(session, now)}


async def save_remaining_time(
    db: AsyncSession, session_id: int, member_id: int, supervisor_pin: str | None, user: User
) -> dict:
    now = utcnow()
    session, pc = await pc_service.load_session_with_pc(db, session_id)
    if session.status != SESSION_ACTIVE or session.is_open_billing:
        raise AppError(409, "cannot_save", "Simpan waktu hanya untuk sesi paket aktif.")
    member = await db.get(Member, member_id)
    if member is None or not member.is_active:
        raise AppError(404, "member_not_found", "Member tidak ditemukan.")
    rem_min = max(0, int((session.expires_at - (session.paused_at or now)).total_seconds()) // 60)
    if rem_min < 1:
        raise AppError(409, "no_remaining_time", "Sisa waktu kurang dari 1 menit.")
    max_save = int(await audit_service.get_setting(db, "saved_minutes_max", 300))
    if rem_min > max_save and not await _verify_supervisor_pin(db, supervisor_pin, user):
        raise AppError(403, "pin_required", f"Simpan waktu di atas {max_save}m perlu PIN supervisor/admin.")
    exp_days = int(await audit_service.get_setting(db, "saved_minutes_expiry_days", 30))
    member.saved_minutes += rem_min
    member.saved_minutes_expires_at = now + timedelta(days=exp_days)
    db.add(MemberMutasi(
        member_id=member.id, jenis="simpan_waktu", jumlah=rem_min,
        saldo_akhir=member.saldo, keterangan=f"Simpan {rem_min}m dari {pc.name}", created_by=user.username,
    ))
    _finish(session, pc, now, "saved_time")
    await audit_service.record_audit(
        db, actor=user.username, action="session_save_time", target=pc.name,
        detail=f"Simpan {rem_min}m ke member {member.nama}",
    )
    await db.commit()
    await pc_service.notify_agent(pc, {"type": "session_end", "session_id": session.id, "reason": "saved_time"})
    if not pc_service.is_agent_unit(pc) and pc.plug_url:
        await plug_service.handle_power_for_session(pc, session_active=False)
    await pc_service.broadcast_pc(pc, now)
    return {"saved_minutes": rem_min, "member_saved_total": member.saved_minutes, "session": session_to_dict(session, now)}


async def move_unit(db: AsyncSession, session_id: int, target_pc_id: int, user: User) -> dict:
    """Move an active session to another available unit with automatic tier rate conversion."""
    now = utcnow()
    session, src_pc = await pc_service.load_session_with_pc(db, session_id)
    if session.status != SESSION_ACTIVE:
        raise AppError(409, "session_not_active", "Sesi tidak aktif.")
    dst_pc = await pc_service.load_pc(db, target_pc_id)
    if dst_pc.id == src_pc.id:
        raise AppError(422, "same_unit", "Unit tujuan sama dengan unit asal.")
    if dst_pc.is_hidden or pc_service.effective_session(dst_pc, now) is not None:
        raise AppError(409, "target_busy", f"{dst_pc.name} tidak tersedia.")
    if pc_service.is_agent_unit(dst_pc) and not pc_service.is_online(dst_pc, now):
        raise AppError(409, "target_offline", f"{dst_pc.name} sedang offline.")

    # Rate conversion if target unit has a different default tier
    old_tier = await pricing.get_tier(db, session.tier_id, active_only=False) if session.tier_id else None
    new_tier = await pricing.get_tier(db, dst_pc.default_tier_id, active_only=False) if dst_pc.default_tier_id else old_tier
    price_diff = 0
    if not session.is_open_billing and old_tier and new_tier and old_tier.id != new_tier.id and new_tier.price_per_hour != old_tier.price_per_hour:
        rem_min = max(1, int((session.expires_at - (session.paused_at or now)).total_seconds() + 59) // 60)
        old_val = pricing.compute_price(old_tier.price_per_hour, rem_min)
        new_val = pricing.compute_price(new_tier.price_per_hour, rem_min)
        price_diff = new_val - old_val
        session.tier_id = new_tier.id
        session.tier_name = new_tier.tier_name
        session.total_paid = max(0, session.total_paid + price_diff)
        if price_diff != 0:
            shift = await shift_service.get_active_shift(db)
            db.add(_new_transaction(
                session=session, pc=dst_pc, kind="pindah_unit", tier_name=new_tier.tier_name,
                price_per_hour=new_tier.price_per_hour, start_time=now, end_time=session.expires_at,
                minutes=rem_min, amount=price_diff, note=f"Pindah dari {src_pc.name} ke {dst_pc.name}",
                user=user, shift_id=shift.id if shift else None, pay_method=PAY_TUNAI,
            ))

    src_pc.current_session = None
    src_pc.status = pc_service.derive_status(src_pc, now)
    session.pc_id = dst_pc.id
    dst_pc.current_session = session
    dst_pc.status = STATUS_IN_USE
    await audit_service.record_audit(
        db, actor=user.username, action="session_move_unit", target=f"{src_pc.name} -> {dst_pc.name}",
        detail=f"Selisih tarif Rp{price_diff:,}",
    )
    await db.commit()
    if pc_service.is_agent_unit(src_pc):
        await pc_service.notify_agent(src_pc, {"type": "session_end", "session_id": session.id, "reason": "moved"})
    if pc_service.is_agent_unit(dst_pc):
        await pc_service.notify_agent(dst_pc, {"type": "session_start", "session": session_to_dict(session, now)})
    await pc_service.broadcast_pc(src_pc, now)
    await pc_service.broadcast_pc(dst_pc, now)
    return {"session": session_to_dict(session, now), "price_diff": price_diff}


async def add_session_accessory(
    db: AsyncSession, session_id: int, accessory_id: int, qty: int, pay_method: str, user: User
) -> dict:
    now = utcnow()
    session, pc = await pc_service.load_session_with_pc(db, session_id)
    if session.status != SESSION_ACTIVE:
        raise AppError(409, "session_not_active", "Sesi tidak aktif.")
    acc = await db.get(Accessory, accessory_id)
    if acc is None or not acc.is_active:
        raise AppError(404, "accessory_not_found", "Aksesori tidak ditemukan.")
    if acc.stok is not None:
        if acc.stok < qty:
            raise AppError(409, "stock_insufficient", f"Stok {acc.nama} tidak cukup (sisa {acc.stok}).")
        acc.stok -= qty
    subtotal = acc.harga * qty
    db.add(SessionAccessory(session_id=session.id, accessory_id=acc.id, nama=acc.nama, harga=acc.harga, qty=qty, subtotal=subtotal))
    shift = await shift_service.get_active_shift(db)
    tx = _new_transaction(
        session=session, pc=pc, kind="aksesoris", tier_name=acc.nama, price_per_hour=acc.harga,
        start_time=now, end_time=now, minutes=qty, amount=subtotal, note=f"{acc.nama} x{qty}",
        user=user, shift_id=shift.id if shift else None, pay_method=pay_method, category="aksesoris",
    )
    db.add(tx)
    await db.commit()
    await pc_service.broadcast_message({"type": "transaction", "event": "created", "transaction": transaction_to_dict(tx)})
    return {"transaction": transaction_to_dict(tx)}


async def force_lock(db: AsyncSession, pc_id: int, user: User | None = None) -> dict:
    """Lock a unit immediately: ends its session (if any) and sends the lock command.

    ps/tv units have no agent, so this only ends the session (the cashier handles the rest).
    """
    now = utcnow()
    pc = await pc_service.load_pc(db, pc_id)
    if pc_service.is_agent_unit(pc) and not pc_service.is_online(pc, now):
        raise AppError(409, "pc_offline", f"{pc.name} is offline and cannot be locked remotely.")
    current = pc_service.effective_session(pc, now)
    ended = None
    if current is not None:
        _finish(current, pc, now, "admin_lock")
        ended = current
        await db.commit()

    if not pc_service.is_agent_unit(pc):
        await pc_service.record_event(pc.id, "locked_by_admin", {"session": ended.id if ended else None, "device_type": pc.device_type})
        # console on a smart plug: the cashier ended it, cut the power too
        await plug_service.handle_power_for_session(pc, session_active=False)
        if ended is not None:
            await pc_service.broadcast_message(
                {"type": "session", "event": "ended", "reason": "admin_lock", "session": session_to_dict(ended, now)}
            )
        await pc_service.broadcast_pc(pc, now)
        return {"pc": pc_to_dict(pc, now), "agent_state": None, "session_ended": ended is not None}

    reply = await pc_service.call_agent(pc, {"type": "lock", "reason": "admin"})
    pc_service.apply_agent_state(pc, reply.get("state"), now)
    await db.commit()
    await pc_service.record_event(pc.id, "locked_by_admin", {"session": ended.id if ended else None})
    if ended is not None:
        await pc_service.broadcast_message(
            {"type": "session", "event": "ended", "reason": "admin_lock", "session": session_to_dict(ended, now)}
        )
    await pc_service.broadcast_pc(pc, now)
    return {"pc": pc_to_dict(pc, now), "agent_state": reply.get("state"), "session_ended": ended is not None}


async def shutdown_pc(
    db: AsyncSession, pc_id: int, delay_seconds: int, restart: bool, message: str, user: User | None = None
) -> dict:
    """Remote shutdown/restart of Windows; an active session is closed first."""
    pc = await pc_service.load_pc(db, pc_id)
    if not pc_service.is_agent_unit(pc):
        raise AppError(409, "not_agent_unit", f"{pc.name} is a {pc.device_type.upper()} unit without an agent — shut it off at the wall / smart plug.")
    if not pc_service.is_online(pc):
        raise AppError(409, "pc_offline", f"{pc.name} is offline and cannot be shut down.")
    delay = max(0, min(int(delay_seconds), 3600))
    reply = await pc_service.call_agent(
        pc,
        {"type": "shutdown", "delay_seconds": delay, "restart": bool(restart), "message": (message or "")[:200]},
    )
    now = utcnow()
    current = pc_service.effective_session(pc, now)
    if current is not None:
        _finish(current, pc, now, "shutdown")
        await db.commit()
        await pc_service.broadcast_message(
            {"type": "session", "event": "ended", "reason": "shutdown", "session": session_to_dict(current, now)}
        )
    await pc_service.record_event(
        pc.id, "restart_requested" if restart else "shutdown_requested", {"delay_seconds": delay, "message": message}
    )
    await pc_service.broadcast_pc(pc, now)
    return {"status": "scheduled", "delay_seconds": delay, "restart": bool(restart), "agent_state": reply.get("state")}
