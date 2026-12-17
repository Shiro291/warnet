# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller build of the client agent:  dist\\WarnetAgent.exe (one file, no console).

    build.bat                                      (on Windows: installs, then builds)
    pyinstaller --noconfirm --clean WarnetAgent.spec

The agent has to be built on Windows (the Tk, Tcl and C libraries are bundled from
the machine that runs the build).  Python 3.10 - 3.13, 64-bit, with Tcl/Tk installed.
"""
from pathlib import Path

HERE = Path(SPECPATH).resolve()  # SPECPATH: folder of this file (provided by PyInstaller)
ICON = HERE / "warnet.ico"

a = Analysis(
    [str(HERE / "run_agent.py")],
    pathex=[str(HERE)],
    binaries=[],
    # the window icon of the lock screen (looked up through warnet_agent.resource_path)
    datas=[(str(HERE / "warnet_agent" / "warnet.png"), "warnet_agent")],
    hiddenimports=[],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    # keep the .exe small: nothing of this is imported by the agent
    excludes=[
        "pydoc", "doctest", "test", "unittest", "pytest", "_pytest", "xmlrpc", "lib2to3",
        "sqlite3", "numpy", "pandas", "matplotlib", "IPython", "jupyter", "notebook",
        "PyQt5", "PyQt6", "PySide2", "PySide6", "wx", "kivy", "setuptools", "pkg_resources",
    ],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.binaries,
    a.datas,
    [],
    name="WarnetAgent",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,  # compressed executables trigger antivirus heuristics on customer PCs
    upx_exclude=[],
    runtime_tmpdir=None,
    console=False,  # no console window: errors go to the log file in the data folder
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=str(ICON) if ICON.is_file() else None,
)
