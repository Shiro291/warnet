@echo off
setlocal EnableExtensions
rem ============================================================================
rem  Warnet -> GitHub backup  (Windows: double-click this file)
rem    - copies this folder into a clone of the GitHub repository and pushes it
rem    - this folder wins: changed files are overwritten, files deleted here are
rem      deleted on GitHub; nothing is force-pushed, the history is kept
rem    - SYNC-TO-GITHUB.bat --check   only report, push nothing
rem  Needs Git for Windows (https://git-scm.com/downloads); the first push opens
rem  a browser window to sign in to GitHub once. The icon files and
rem  WarnetAgent.exe (build artifacts) are not uploaded; agent\build.bat
rem  regenerates them.
rem  Other target:  set WARNET_GIT_URL=https://github.com/you/other-repo.git
rem ============================================================================
cd /d "%~dp0"
if not defined WARNET_GIT_URL (set "REPO=https://github.com/Shiro291/warnet.git") else set "REPO=%WARNET_GIT_URL%"
set "MIRROR=.github-sync\warnet"
set "MODE=push"
if /i "%~1"=="--check" set "MODE=check"

where git >nul 2>nul
if errorlevel 1 (
    echo.
    echo Git is not installed. Install "Git for Windows" from https://git-scm.com/downloads
    echo and run this file again.
    pause
    exit /b 1
)

rem --- a private clone of the repository, kept between runs -------------------
if not exist "%MIRROR%\.git" (
    if exist "%MIRROR%" rmdir /s /q "%MIRROR%"
    echo Cloning the GitHub repository...
    git clone --quiet "%REPO%" "%MIRROR%"
    if errorlevel 1 (
        echo Cloning failed. Check the address: %REPO%
        pause
        exit /b 1
    )
)
git -C "%MIRROR%" remote set-url origin "%REPO%"
git -C "%MIRROR%" fetch --quiet origin
git -C "%MIRROR%" rev-parse --verify --quiet origin/main >nul 2>nul
if errorlevel 1 (
    git -C "%MIRROR%" checkout --quiet -B main
) else (
    git -C "%MIRROR%" reset --hard --quiet origin/main
)

rem --- copy this folder into the clone, same exclusions as .gitignore ----------
robocopy . "%MIRROR%" /E /NFL /NDL /NJH /NJS /NP /XD .git .github-sync .vercel dist data .venv __pycache__ .pytest_cache build target /XF *.pyc *.log *.pid agent.cfg .env warnet.ico warnet.png warnet-launcher warnet-launcher.exe WarnetAgent.exe >nul
if errorlevel 8 (
    echo Copying the files into the clone failed.
    pause
    exit /b 1
)
for /f "delims=" %%F in ('git -C "%MIRROR%" ls-files') do if not exist "%%F" del /q "%MIRROR%\%%F"
git -C "%MIRROR%" add -A

rem --- compare, commit, push ---------------------------------------------------
git -C "%MIRROR%" diff --cached --quiet
if not errorlevel 1 (
    echo GitHub already matches this folder.
    timeout /t 3 >nul
    exit /b 0
)
if "%MODE%"=="check" (
    echo GitHub does NOT match this folder. Run this file without --check to upload:
    git -C "%MIRROR%" diff --cached --stat
    pause
    exit /b 1
)
set /a CHANGED=0
for /f %%C in ('git -C "%MIRROR%" diff --cached --name-only') do set /a CHANGED+=1
echo Uploading %CHANGED% changed file(s)...

set "NAME=" & set "MAIL="
for /f "delims=" %%N in ('git config user.name') do set "NAME=%%N"
for /f "delims=" %%E in ('git config user.email') do set "MAIL=%%E"
if not defined NAME set "NAME=warnet"
if not defined MAIL set "MAIL=warnet@localhost"
git -C "%MIRROR%" -c user.name="%NAME%" -c user.email="%MAIL%" commit --quiet -m "Sync from local folder: %DATE% %TIME%"
if errorlevel 1 (
    echo Nothing was committed - see the message above.
    pause
    exit /b 1
)
git -C "%MIRROR%" push --quiet -u origin main
if errorlevel 1 (
    echo.
    echo The push failed. If this is a sign-in problem, open a terminal in the folder
    echo     %CD%\%MIRROR%
    echo and run  git push  once by hand, then run this file again.
    pause
    exit /b 1
)
set "COUNT="
for /f %%C in ('git -C "%MIRROR%" ls-files ^| find /c /v ""') do set "COUNT=%%C"
echo.
echo [ok] GitHub matches this folder: %COUNT% files.
timeout /t 5 >nul
exit /b 0
