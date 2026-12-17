@echo off
setlocal EnableExtensions EnableDelayedExpansion
rem Remove the Warnet agent from this Windows PC.
rem   uninstall.bat        removes the program and the auto-start
rem   uninstall.bat /ALL   also deletes the data folder (log, token, saved session)
rem If the files in %LOCALAPPDATA%\WarnetAgent were deleted by hand, run this from a folder
rem that still contains WarnetAgent.exe.

set "DEST=%LOCALAPPDATA%\WarnetAgent"
set "DATA=%ProgramData%\WarnetAgent"
set "EXE=%DEST%\WarnetAgent.exe"
if not exist "%EXE%" set "EXE=%~dp0WarnetAgent.exe"

rem 1) auto-start off; this also re-enables the Task Manager policy
if exist "%EXE%" (
    "%EXE%" remove-autostart --config "%DEST%\agent.cfg"
) else (
    schtasks /Delete /TN "Warnet Agent" /F >nul 2>nul
    reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v WarnetAgent /f >nul 2>nul
)

rem 2) stop the agent
taskkill /F /IM WarnetAgent.exe >nul 2>nul
timeout /t 2 /nobreak >nul

rem 3) the program folder
if exist "%DEST%" rd /s /q "%DEST%"

if /i "%~1"=="/ALL" (
    if exist "%DATA%" rd /s /q "%DATA%"
    echo Removed %DEST% and %DATA%
) else (
    echo Removed %DEST%. The data folder %DATA% was kept ^(log, token, saved session^);
    echo run "uninstall.bat /ALL" to delete it too.
)
echo The Task Manager policy is enabled again. Sign out and back in if Task Manager stays hidden.
pause
