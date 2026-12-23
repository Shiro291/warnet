@echo off
setlocal EnableExtensions EnableDelayedExpansion
rem ============================================================================
rem  Warnet ONE-CLICK  (server machine, Windows 10 1803+)
rem    - first run:  detects Python, installs everything (auto-start included),
rem                 starts the server, opens the dashboard in the browser
rem    - later runs: server already up -> just opens the dashboard
rem    - /remove-startup: undo the auto-start. /boot is used by the auto-start
rem      itself (no pauses, tolerates no internet for the dependency refresh)
rem  Put this file in the warnet-management-system folder (next to "server").
rem ============================================================================
cd /d "%~dp0"
set "PORT=8000"
if defined WARNET_PORT set "PORT=%WARNET_PORT%"
set "URL=http://127.0.0.1:%PORT%"
set "BOOT="
if /i "%~1"=="/boot" set "BOOT=1"
if /i "%~1"=="/remove-startup" goto :remove
if /i "%~1"=="/lock-ip" goto :lockip

call :health
if !ERR!==0 (
    start "" "%URL%"
    echo The Warnet server is already running - opening the dashboard.
    timeout /t 3 >nul
    exit /b 0
)

echo === Warnet first-time setup =================================================
echo.

rem --- Python ---------------------------------------------------------------
set "PY="
py -3 -c "import sys" >nul 2>nul && set "PY=py -3"
if not defined PY python -c "import sys" >nul 2>nul && set "PY=python"
if not defined PY (
    echo Python was not found. Trying to install it with winget ^(needs internet^)...
    winget install -e --id Python.Python.3.12 --accept-source-agreements --accept-package-agreements >nul
    py -3 -c "import sys" >nul 2>nul && set "PY=py -3"
)
if not defined PY (
    echo.
    echo Python could not be found or installed automatically.
    echo Install Python 3.10+ from https://www.python.org/downloads/ 
    echo ^(tick "Add python.exe to PATH" in its installer^), then run this file again.
    pause
    exit /b 1
)
echo [ok] Python

rem --- private environment + dependencies -----------------------------------
if not exist "server\.venv\Scripts\python.exe" (
    echo Creating a private Python environment for the server ^(done once^)...
    %PY% -m venv server\.venv
    if errorlevel 1 ( echo Could not create the environment. & pause & exit /b 1 )
)
if not defined BOOT server\.venv\Scripts\python.exe -m pip install --quiet --upgrade pip
server\.venv\Scripts\python.exe -m pip install --quiet -r server\requirements.txt
if errorlevel 1 ( set "PIPFAIL=1" ) else ( set "PIPFAIL=" )
if defined PIPFAIL if defined BOOT echo [boot] Dependencies could not be refreshed - starting with the installed ones.
if defined PIPFAIL if not defined BOOT ( echo Installing the dependencies failed - is this PC online? & pause & exit /b 1 )
echo [ok] Dependencies

rem --- configuration ---------------------------------------------------------
if not exist "server\.env" (
    set "SECRET="
    for /f "delims=" %%S in ('server\.venv\Scripts\python.exe -c "import secrets;print(secrets.token_hex(24))"') do set "SECRET=%%S"
    > server\.env (
        echo WARNET_AGENT_ENROLL_SECRET=!SECRET!
        echo WARNET_CAFE_NAME=Premium Gaming
        echo WARNET_TIMEZONE=Asia/Jakarta
    )
    echo [ok] server\.env created - enrollment secret ^(the dashboard's Setup tab turns it into ready-made agent setups^): !SECRET!
    echo Installing auto-start ^(the server comes back by itself after every reboot^)...
    server\.venv\Scripts\python.exe server\run.py install-autostart
    if errorlevel 1 ( echo Auto-start could not be installed - the server will not come back by itself. )
)

rem --- firewall, best effort ^(needs admin; the LAN still works without it^) --
netsh advfirewall firewall add rule name="Premium Gaming Server" dir=in action=allow protocol=TCP localport=%PORT% >nul 2>nul

rem --- start the server ------------------------------------------------------
echo Starting the Warnet server ^(minimised window - do not close it^)...
start "Warnet Server" /MIN cmd /c "cd /d "%~dp0server" && .venv\Scripts\python.exe run.py"

echo Waiting for the server to come up...
set /a TRIES=0
:waitloop
call :health
if !ERR!==0 goto ready
set /a TRIES+=1
if !TRIES! GEQ 90 ( echo The server did not come up - check the window above. & pause & exit /b 1 )
timeout /t 1 /nobreak >nul
goto waitloop

:ready
echo [ok] Server is up
start "" "%URL%"
echo.
echo The dashboard is opening in your browser.
echo  - first admin password: server\data\initial-admin-password.txt 
echo    ^(deleted after the first sign-in - change it in the dashboard^)
echo  - gaming PCs: in the dashboard open the Setup tab and download the
echo    ready-made agent setup, extract it on a gaming PC and double-click
echo    SETUP-AGENT.bat. The enrollment secret printed above is only for
echo    manual installs.
echo.
echo Run this file any time: with the server already up it just opens the dashboard.
if not defined BOOT pause
exit /b 0

:remove
if not exist "server\.venv\Scripts\python.exe" (
    echo The environment is not set up yet - there is no auto-start to remove.
    pause
    exit /b 0
)
server\.venv\Scripts\python.exe server\run.py remove-autostart
if errorlevel 1 ( echo Removing auto-start failed - see the message above. & pause & exit /b 1 )
echo Done. The server no longer starts by itself after a reboot.
pause
exit /b 0

:lockip
echo Mengunci IP LAN/Wi-Fi saat ini sebagai IP Statis ^(butuh Run as administrator^)...
powershell -NoProfile -Command "
$cfg = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -ne $null -and $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1;
if (-not $cfg) { Write-Host '[err] Tidak ada koneksi Wi-Fi/LAN aktif.'; exit 1 }
$ip = ($cfg.IPv4Address | Select-Object -First 1).IPAddress;
$prefix = ($cfg.IPv4Address | Select-Object -First 1).PrefixLength;
$gw = $cfg.IPv4DefaultGateway.NextHop;
$dns = ($cfg.DNSServer | Where-Object { $_.AddressFamily -eq 2 } | Select-Object -First 1).ServerAddresses;
if (-not $dns) { $dns = @($gw, '8.8.8.8') }
$alias = $cfg.InterfaceAlias;
$bits = [uint32]([math]::Pow(2,32) - [math]::Pow(2,32 - $prefix));
$mask = '{0}.{1}.{2}.{3}' -f (($bits -shr 24) -band 255),(($bits -shr 16) -band 255),(($bits -shr 8) -band 255),($bits -band 255);
Write-Host ('Interface: ' + $alias + ' | IP: ' + $ip + ' | Mask: ' + $mask + ' | Gateway: ' + $gw);
netsh interface ip set address name=\"$alias\" static $ip $mask $gw;
if ($LASTEXITCODE -ne 0) { Write-Host '[err] Gagal mengunci IP. Klik kanan START-HERE.bat -> Run as administrator.'; exit 1 }
netsh interface ip set dns name=\"$alias\" static $($dns[0]);
Write-Host '[ok] IP statis berhasil dikunci: ' $ip
"
pause
exit /b 0

:health
curl -s -o nul -m 3 "%URL%/api/health" >nul 2>nul
if errorlevel 1 ( set "ERR=1" ) else ( set "ERR=0" )
exit /b 0
