@echo off
setlocal EnableExtensions EnableDelayedExpansion
rem Install the Warnet agent on this Windows PC (no admin rights needed).
rem
rem   install.bat        asks for the server address, the enrollment secret and the PC name
rem   install.bat /S     silent: uses the agent.cfg in this folder as it is
rem
rem It copies WarnetAgent.exe and agent.cfg to %LOCALAPPDATA%\WarnetAgent, registers the
rem auto-start (Scheduled Task at logon, Run key as fallback) and starts the agent.
rem Use letters and digits only in the secret: batch files cannot quote other characters safely.
rem Put this file next to dist\WarnetAgent.exe (or next to a copy of WarnetAgent.exe).

cd /d "%~dp0"
set "DEST=%LOCALAPPDATA%\WarnetAgent"
set "CFG=%~dp0agent.cfg"
set "EXE=%~dp0dist\WarnetAgent.exe"
if not exist "%EXE%" set "EXE=%~dp0WarnetAgent.exe"
if not exist "%EXE%" (
    echo WarnetAgent.exe was not found next to this script or in dist\. Run build.bat first.
    exit /b 1
)

if /i "%~1"=="/S" goto :copy
if exist "%CFG%" (
    set "REUSE="
    set /p "REUSE=Keep the agent.cfg already in this folder [Y/n]? "
    if not "!REUSE!"=="n" if not "!REUSE!"=="N" goto :copy
)
set "SERVER="
set "SECRET="
set "PCNAME="
set /p "SERVER=Server address, e.g. 192.168.1.10:8000 []: "
set /p "SECRET=Enrollment secret from the server [change-me-before-deployment]: "
set /p "PCNAME=PC name for the dashboard [Enter = this computer's name]: "
if "%SERVER%"=="" set "SERVER=192.168.1.10:8000"
if "%SECRET%"=="" set "SECRET=change-me-before-deployment"
echo !SERVER!| findstr /r ":[0-9][0-9]*$" >nul || set "SERVER=!SERVER!:8000"
set "URL=http://!SERVER!"
if /i "!SERVER:~0,4!"=="http" set "URL=!SERVER!"
> "%CFG%" (
    echo ; Warnet Agent configuration - written by install.bat
    echo [server]
    echo url = !URL!
    echo secret = !SECRET!
    echo.
    echo [agent]
    echo pc_name = !PCNAME!
    echo.
    echo [screenshot]
    echo max_width = 1024
    echo quality = 40
)
echo Wrote %CFG%

:copy
if not exist "%CFG%" (
    echo There is no agent.cfg in this folder. Run install.bat without /S to create one,
    echo or copy agent.cfg.example to agent.cfg and edit it.
    exit /b 1
)
rem A running agent keeps its .exe locked: stop it first (the session is saved and comes back)
taskkill /F /IM WarnetAgent.exe >nul 2>nul
if not exist "%DEST%" mkdir "%DEST%"
copy /y "%EXE%" "%DEST%\WarnetAgent.exe" >nul || goto :failed
copy /y "%CFG%" "%DEST%\agent.cfg" >nul || goto :failed
echo Installed to %DEST%
"%DEST%\WarnetAgent.exe" install-autostart --config "%DEST%\agent.cfg" || goto :failed
start "" "%DEST%\WarnetAgent.exe" --config "%DEST%\agent.cfg"
echo The agent is starting. This report takes a few seconds:
"%DEST%\WarnetAgent.exe" doctor --config "%DEST%\agent.cfg"
pause
exit /b 0
:failed
echo.
echo INSTALL FAILED - see the messages above
pause
exit /b 1
