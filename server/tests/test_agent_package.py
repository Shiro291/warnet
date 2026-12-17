"""Ready-made agent setup package: the builder and its endpoints."""
from __future__ import annotations

import io
import zipfile
from pathlib import Path

from conftest import ADMIN_PASSWORD, ENROLL_SECRET

from app.agent_package import (
    EXE_NAME,
    SETUP_BAT_NAME,
    build_agent_package,
    find_agent_exe,
    normalize_base_url,
    server_urls,
)


def make_agent_dir(tmp_path: Path) -> Path:
    agent = tmp_path / "agent"
    (agent / "warnet_agent").mkdir(parents=True)
    (agent / "warnet_agent" / "__init__.py").write_text("", encoding="utf-8")
    (agent / "install.bat").write_bytes(b"@echo off\r\n")
    (agent / "agent.cfg.example").write_text("[server]\n", encoding="utf-8")
    (agent / "dist").mkdir()
    (agent / "dist" / EXE_NAME).write_bytes(b"MZ-fake-exe")
    (agent / "__pycache__").mkdir()
    (agent / "__pycache__" / "junk.pyc").write_bytes(b"junk")
    (agent / "agent.cfg").write_text("[server]\nurl = stale-operator-file\n", encoding="utf-8")
    return agent


def read_zip(data: bytes) -> zipfile.ZipFile:
    return zipfile.ZipFile(io.BytesIO(data))


def test_normalize_base_url_keeps_only_scheme_and_host():
    assert normalize_base_url("http://192.168.1.10:8000/") == "http://192.168.1.10:8000"
    assert normalize_base_url("https://x.example.com/sub?q=1") == "https://x.example.com"
    assert normalize_base_url("HTTPS://X.EXAMPLE.COM") == "https://X.EXAMPLE.COM"
    assert normalize_base_url("ftp://x") is None
    assert normalize_base_url("192.168.1.10:8000") is None
    assert normalize_base_url("") is None
    assert normalize_base_url(None) is None


def test_server_urls_prefers_base_then_lan_over_loopback():
    urls = server_urls("http://192.0.2.50:9999")
    assert urls[0] == "http://192.0.2.50:9999"
    assert len(set(urls)) == len(urls)
    assert all(u.startswith(("http://", "https://")) for u in urls)
    # a loopback base only serves a browser on the server PC: it must not win
    urls = server_urls("http://127.0.0.1:8000/")
    assert len(urls) == 1 or urls[0] != "http://127.0.0.1:8000"
    # junk never becomes an address
    urls = server_urls("not a url")
    assert urls and all(u.startswith("http") for u in urls)


def test_find_agent_exe_prefers_the_one_next_to_install_bat(tmp_path):
    agent = make_agent_dir(tmp_path)
    assert find_agent_exe(agent) == agent / "dist" / EXE_NAME
    (agent / EXE_NAME).write_bytes(b"root-exe")
    assert find_agent_exe(agent).read_bytes() == b"root-exe"
    bare = tmp_path / "bare"
    bare.mkdir()
    assert find_agent_exe(bare) is None


def test_build_agent_package_contents(tmp_path):
    agent = make_agent_dir(tmp_path)
    data = build_agent_package(agent, "http://192.0.2.50:8000", "s3cret")
    zf = read_zip(data)
    names = set(zf.namelist())
    assert {"install.bat", "agent.cfg.example", "warnet_agent/__init__.py", "agent.cfg",
            SETUP_BAT_NAME, EXE_NAME} <= names
    # runtime and build junk stays out; the operator's own agent.cfg is replaced
    assert "__pycache__/junk.pyc" not in names
    assert "dist/WarnetAgent.exe" not in names
    cfg = zf.read("agent.cfg").decode("utf-8")
    assert "url = http://192.0.2.50:8000" in cfg and "secret = s3cret" in cfg
    assert "stale-operator-file" not in cfg
    assert "\r\n" in cfg  # Windows friendly
    bat = zf.read(SETUP_BAT_NAME).decode("ascii")
    assert "\r\n" in bat and "install.bat" in bat
    assert zf.read(EXE_NAME) == b"MZ-fake-exe"


def test_build_agent_package_without_exe(tmp_path):
    agent = make_agent_dir(tmp_path)
    (agent / "dist" / EXE_NAME).unlink()
    names = set(read_zip(build_agent_package(agent, "http://x:1", "s")).namelist())
    assert EXE_NAME not in names and SETUP_BAT_NAME in names


def test_agent_setup_requires_auth(client):
    assert client.get("/api/agent-setup").status_code == 401
    assert client.get("/api/agent-setup/package").status_code == 401


def test_agent_setup_info(client, headers):
    response = client.get("/api/agent-setup", headers=headers)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["agent_dir_found"] is True
    assert body["secret"] == ENROLL_SECRET
    assert body["secret_is_default"] is False
    assert body["server_urls"]
    assert all(u.startswith("http") for u in body["server_urls"])


def test_agent_setup_package_endpoint(client, headers):
    response = client.get("/api/agent-setup/package?base=http://192.0.2.50:9999", headers=headers)
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/zip"
    assert "warnet-agent-setup.zip" in response.headers["content-disposition"]
    zf = read_zip(response.content)
    names = set(zf.namelist())
    assert {"agent.cfg", SETUP_BAT_NAME, "install.bat", "run_agent.py"} <= names
    cfg = zf.read("agent.cfg").decode("utf-8")
    assert "url = http://192.0.2.50:9999" in cfg
    assert f"secret = {ENROLL_SECRET}" in cfg


def test_agent_setup_package_rejects_garbage_base(client, headers):
    response = client.get("/api/agent-setup/package?base=not-a-url", headers=headers)
    assert response.status_code == 200
    cfg = read_zip(response.content).read("agent.cfg").decode("utf-8")
    assert "url = http://" in cfg  # fell back to the server's own addresses
