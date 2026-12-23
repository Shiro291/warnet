<#
.SYNOPSIS
    Premium Gaming - 1-Command Client PC Setup (Local or Remote via OpenSSH / Tailscale / RustDesk).
.DESCRIPTION
    Downloads/updates the Premium Gaming repository on the client Windows PC, installs Python 3.12
    via winget if missing, creates server\.venv, writes server\.env, opens Firewall TCP port 8000,
    registers auto-start at Windows sign-in, and starts the server.
    Optionally locks the active LAN/Wi-Fi IP as static (-LockIp).
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File tools\remote-setup.ps1 -RepoUrl "https://github.com/Shiro291/warnet.git"
    powershell -ExecutionPolicy Bypass -File tools\remote-setup.ps1 -RepoUrl "https://github.com/Shiro291/warnet.git" -CafeName "Premium Gaming" -LockIp
#>
param(
    [string]$RepoUrl = "https://github.com/Shiro291/warnet.git",
    [string]$InstallDir = "C:\PremiumGaming",
    [string]$CafeName = "Premium Gaming",
    [int]$Port = 8000,
    [switch]$LockIp,
    [switch]$NoStart
)

$ErrorActionPreference = "Stop"

Write-Host "=== Premium Gaming Remote / Client Setup ===" -ForegroundColor Cyan

function Ensure-Cmd($name, $wingetId) {
    if (Get-Command $name -ErrorAction SilentlyContinue) { return $true }
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        Write-Host "[setup] Installing $name via winget ($wingetId)..." -ForegroundColor Yellow
        winget install -e --id $wingetId --accept-source-agreements --accept-package-agreements | Out-Host
        $env:Path = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path", "User")
    }
    return [bool](Get-Command $name -ErrorAction SilentlyContinue)
}

if (-not (Ensure-Cmd "git" "Git.Git")) {
    throw "Git not found and winget could not install it. Install Git for Windows first."
}

$hasPy = $false
foreach ($c in @("py", "python")) {
    if (Get-Command $c -ErrorAction SilentlyContinue) { $hasPy = $true; break }
}
if (-not $hasPy) {
    Ensure-Cmd "python" "Python.Python.3.12" | Out-Null
}

# Clone or update
if (Test-Path "$InstallDir\.git") {
    Write-Host "[ok] Existing installation found at $InstallDir — pulling latest..." -ForegroundColor Green
    git -C $InstallDir pull --ff-only
} elseif (Test-Path "$InstallDir\server\run.py") {
    Write-Host "[ok] Existing folder found at $InstallDir (non-git) — keeping files." -ForegroundColor Green
} else {
    Write-Host "[setup] Cloning $RepoUrl -> $InstallDir..." -ForegroundColor Cyan
    git clone --depth 1 $RepoUrl $InstallDir
}

$serverDir = Join-Path $InstallDir "server"
$venvPy = Join-Path $serverDir ".venv\Scripts\python.exe"
if (-not (Test-Path $venvPy)) {
    Write-Host "[setup] Creating Python virtual environment..." -ForegroundColor Cyan
    if (Get-Command py -ErrorAction SilentlyContinue) {
        py -3 -m venv "$serverDir\.venv"
    } else {
        python -m venv "$serverDir\.venv"
    }
}

Write-Host "[setup] Installing dependencies..." -ForegroundColor Cyan
& $venvPy -m pip install --quiet -r "$serverDir\requirements.txt"

# Ensure .env exists (never overwrites existing secret)
$envFile = Join-Path $serverDir ".env"
if (-not (Test-Path $envFile)) {
    $secret = (& $venvPy -c "import secrets; print(secrets.token_hex(24))").Trim()
    @(
        "WARNET_AGENT_ENROLL_SECRET=$secret",
        "WARNET_CAFE_NAME=$CafeName",
        "WARNET_TIMEZONE=Asia/Jakarta",
        "WARNET_PORT=$Port"
    ) | Set-Content -Path $envFile -Encoding UTF8
    Write-Host "[ok] Created $envFile" -ForegroundColor Green
}

# Open Windows Firewall TCP port (requires admin)
try {
    netsh advfirewall firewall add rule name="Premium Gaming Server" dir=in action=allow protocol=TCP localport=$Port | Out-Null
    Write-Host "[ok] Firewall TCP port $Port opened." -ForegroundColor Green
} catch {
    Write-Warning "Could not open firewall port $Port (run as Administrator)."
}

# Install auto-start at sign-in
Push-Location $serverDir
try {
    & $venvPy run.py install-autostart | Out-Host
} catch {
    Write-Warning "Auto-start registration skipped: $_"
} finally {
    Pop-Location
}

# Optional: lock current active LAN/Wi-Fi IP as static
if ($LockIp) {
    try {
        $cfg = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -ne $null -and $_.NetAdapter.Status -eq 'Up' } | Select-Object -First 1
        if ($cfg) {
            $ip = ($cfg.IPv4Address | Select-Object -First 1).IPAddress
            $prefix = ($cfg.IPv4Address | Select-Object -First 1).PrefixLength
            $gw = $cfg.IPv4DefaultGateway.NextHop
            $dns = ($cfg.DNSServer | Where-Object { $_.AddressFamily -eq 2 } | Select-Object -First 1).ServerAddresses
            if (-not $dns) { $dns = @($gw, "8.8.8.8") }
            $bits = [uint32]([math]::Pow(2,32) - [math]::Pow(2,32 - $prefix))
            $mask = "{0}.{1}.{2}.{3}" -f (($bits -shr 24) -band 255),(($bits -shr 16) -band 255),(($bits -shr 8) -band 255),($bits -band 255)
            netsh interface ip set address name="$($cfg.InterfaceAlias)" static $ip $mask $gw | Out-Null
            netsh interface ip set dns name="$($cfg.InterfaceAlias)" static $($dns[0]) | Out-Null
            Write-Host "[ok] Static IP locked: $ip ($($cfg.InterfaceAlias))" -ForegroundColor Green
        }
    } catch {
        Write-Warning "Could not lock static IP: $_"
    }
}

# Detect LAN IP
$lanIp = "127.0.0.1"
try {
    $sock = New-Object System.Net.Sockets.UdpClient
    $sock.Connect("8.8.8.8", 80)
    $lanIp = $sock.Client.LocalEndPoint.Address.ToString()
    $sock.Close()
} catch {}

if (-not $NoStart) {
    Write-Host "[setup] Starting Premium Gaming server on port $Port..." -ForegroundColor Cyan
    Start-Process -FilePath $venvPy -ArgumentList "run.py" -WorkingDirectory $serverDir -WindowStyle Minimized
    Start-Sleep -Seconds 3
}

Write-Host ""
Write-Host "=== SETUP COMPLETE ===" -ForegroundColor Magenta
Write-Host "Portal Cloud (Online): https://premiumgaming.vercel.app"
Write-Host "Dashboard (PC)       : http://127.0.0.1:$Port"
Write-Host "Dashboard (HP/Tablet): http://${lanIp}:$Port"
Write-Host "Billboard Publik     : http://${lanIp}:$Port/billboard"
Write-Host "TV Kiosk             : http://${lanIp}:$Port/tv"
Write-Host "Initial admin pass   : $serverDir\data\initial-admin-password.txt"
Write-Host "Initial dev pass     : $serverDir\data\initial-dev-password.txt"
