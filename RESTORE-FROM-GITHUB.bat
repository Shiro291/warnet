@echo off
rem ============================================================================
rem  Rebuild the warnet-management-system files from this repository's backup.
rem  Needs Python 3 (https://www.python.org/downloads/ - tick "Add to PATH").
rem  Double-click this file inside a clone/download of the repository.
rem ============================================================================
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
    echo Python 3 was not found. Install it from https://www.python.org/downloads/
    echo and run this file again.
    pause
    exit /b 1
)
python restore.py
echo.
pause
