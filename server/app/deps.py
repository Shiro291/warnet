"""Authorization dependencies: Bearer token -> User, and role checks."""
from __future__ import annotations

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from .database import get_db
from .models import OWNER_ROLES, ROLE_DEVELOPER, ROLE_MEMBER, STAFF_ROLES, User
from .security import decode_token

bearer = HTTPBearer(auto_error=False)


def _unauthorized(detail: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


async def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
    db: AsyncSession = Depends(get_db),
) -> User:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise _unauthorized("Not authenticated.")
    try:
        payload = decode_token(credentials.credentials)
        user_id = int(payload["sub"])
    except jwt.ExpiredSignatureError:
        raise _unauthorized("Your session expired, please sign in again.")
    except (jwt.PyJWTError, KeyError, ValueError):
        raise _unauthorized("Invalid access token.")
    user = await db.get(User, user_id)
    if user is None or not user.is_active:
        raise _unauthorized("Account not found or disabled.")
    # If this user belongs to an owner whose access was closed by developer, lock them out too
    if user.owner_id:
        owner = await db.get(User, user.owner_id)
        if owner is not None and not owner.is_active:
            raise _unauthorized("Akses pemilik rental ini sedang ditutup.")
    return user


async def require_staff(user: User = Depends(get_current_user)) -> User:
    """Allow developer, owner, admin, supervisor, cashier, teknisi. Strictly block members."""
    if user.role not in STAFF_ROLES:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Staff role required.")
    return user


async def require_admin(user: User = Depends(get_current_user)) -> User:
    """Allow owner, admin (legacy alias), and developer."""
    if user.role not in OWNER_ROLES:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Owner / Administrator role required.")
    return user


require_owner = require_admin


async def require_developer(user: User = Depends(get_current_user)) -> User:
    """Allow only the master developer account."""
    if user.role != ROLE_DEVELOPER:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Developer role required.")
    return user


async def require_member(user: User = Depends(get_current_user)) -> User:
    """Allow logged-in member (or staff testing)."""
    if user.role != ROLE_MEMBER and user.role not in STAFF_ROLES:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Member account required.")
    return user
