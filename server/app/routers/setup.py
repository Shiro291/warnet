"""Setup tab endpoints: what the dashboard needs to hand out the agent, and the
ready-made agent setup zip itself. Admin-only: the zip carries the enrollment
secret, which is exactly the power it must not hand to a cashier account."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response

from ..agent_package import PACKAGE_NAME, build_agent_package, find_agent_exe, server_urls
from ..config import DEFAULT_ENROLL_SECRET, settings
from ..deps import require_admin
from ..models import User

router = APIRouter(prefix="/agent-setup", tags=["setup"])


@router.get("")
async def agent_setup_info(
    request: Request, base: str | None = None, _admin: User = Depends(require_admin)
) -> dict:
    """Everything the Setup tab shows: where the agent folder is, whether the
    built exe is there, the enrollment secret (manual installs) and the
    addresses the gaming PCs can use."""
    agent_dir = settings.agent_dir
    return {
        "agent_dir": str(agent_dir),
        "agent_dir_found": agent_dir.is_dir(),
        "exe_present": agent_dir.is_dir() and find_agent_exe(agent_dir) is not None,
        "secret": settings.agent_enroll_secret,
        "secret_is_default": settings.agent_enroll_secret == DEFAULT_ENROLL_SECRET,
        "server_urls": server_urls(base or str(request.base_url)),
    }


@router.get("/package")
async def agent_setup_package(
    request: Request, base: str | None = None, _admin: User = Depends(require_admin)
) -> Response:
    """The ready-made agent setup zip (agent folder + pre-filled agent.cfg +
    SETUP-AGENT.bat, WarnetAgent.exe when the server has one)."""
    agent_dir = settings.agent_dir
    if not agent_dir.is_dir():
        raise HTTPException(
            status_code=404,
            detail=f"The agent folder was not found on the server: {agent_dir}. "
            "Put the full warnet-management-system folder on the server PC.",
        )
    url = server_urls(base or str(request.base_url))[0]
    content = build_agent_package(agent_dir, url, settings.agent_enroll_secret)
    return Response(
        content=content,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{PACKAGE_NAME}"'},
    )
