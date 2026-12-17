@echo off
rem Build WarnetAgent.exe from the sources in this folder. Run it on Windows x64.
setlocal
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (set "PY=py -3") else (set "PY=python")
echo [1/4] Python with Tcl/Tk
%PY% -c "import sys, tkinter; print(sys.version)" || goto :error
echo [2/4] Installing the dependencies
%PY% -m pip install --upgrade pip || goto :error
%PY% -m pip install -r requirements-dev.txt || goto :error
echo [3/4] Icons (generated from make_icon.py when missing)
rem in the project folder the tool sits at ..\tools\make_icon.py;
rem next to a WarnetAgent.exe it was shipped with the icons already
if not exist warnet.ico (%PY% ..\tools\make_icon.py >nul 2>nul || %PY% tools\make_icon.py || goto :error)
if not exist warnet_agent\warnet.png (%PY% ..\tools\make_icon.py >nul 2>nul || %PY% tools\make_icon.py || goto :error)
echo [4/4] PyInstaller
%PY% -m PyInstaller --noconfirm --clean WarnetAgent.spec || goto :error
echo.
echo Done: %CD%\dist\WarnetAgent.exe
echo Next: copy dist\WarnetAgent.exe together with install.bat to every PC and run it there.
pause
exit /b 0
:error
echo.
echo BUILD FAILED - see the messages above
pause
exit /b 1
