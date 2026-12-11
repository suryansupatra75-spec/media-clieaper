<#
.SYNOPSIS
Launch AutoClip Studio backend in web mode (local-only by default, or LAN/mobile with -Lan).

.EXAMPLE
.\run_studio.ps1
.\run_studio.ps1 -Lan
.\run_studio.ps1 -Lan -Port 8000 -AccessToken "my-secret-token"
#>
param(
    [switch]$Lan,
    [int]$Port = 8000,
    [string]$AccessToken = "",
    [string]$ExtraOrigins = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$PythonExe = Join-Path $RepoRoot ".venv\Scripts\python.exe"

if (-not (Test-Path $PythonExe)) {
    Write-Error "Virtual environment Python not found at $PythonExe. Set up .venv before launching."
    exit 1
}

$FfmpegDir = Join-Path $RepoRoot "resources\ffmpeg"
$FfmpegExe = Join-Path $FfmpegDir "ffmpeg.exe"
$FfprobeExe = Join-Path $FfmpegDir "ffprobe.exe"

if (Test-Path $FfmpegExe) {
    $env:AUTOCLIP_FFMPEG_PATH = $FfmpegExe
} else {
    Write-Warning "ffmpeg.exe not found at $FfmpegExe; falling back to default lookup."
}

if (Test-Path $FfprobeExe) {
    $env:AUTOCLIP_FFPROBE_PATH = $FfprobeExe
} else {
    Write-Warning "ffprobe.exe not found at $FfprobeExe; falling back to default lookup."
}

$BindHost = if ($Lan) { "0.0.0.0" } else { "127.0.0.1" }
$env:AUTOCLIP_MODE = "web"
$env:AUTOCLIP_HOST = $BindHost

if ($Lan) {
    $env:AUTOCLIP_MOBILE_ORIGINS = "true"
}

if ($AccessToken -ne "") {
    $env:AUTOCLIP_ACCESS_TOKEN = $AccessToken
}

if ($ExtraOrigins -ne "") {
    if ($env:AUTOCLIP_ALLOWED_ORIGINS) {
        $env:AUTOCLIP_ALLOWED_ORIGINS = "$($env:AUTOCLIP_ALLOWED_ORIGINS),$ExtraOrigins"
    } else {
        $env:AUTOCLIP_ALLOWED_ORIGINS = $ExtraOrigins
    }
}

function Get-LanIPv4Addresses {
    $ips = @()
    try {
        $interfaces = [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()
        foreach ($nic in $interfaces) {
            if ($nic.OperationalStatus -ne [System.Net.NetworkInformation.OperationalStatus]::Up) {
                continue
            }
            if ($nic.NetworkInterfaceType -eq [System.Net.NetworkInformation.NetworkInterfaceType]::Loopback) {
                continue
            }
            $props = $nic.GetIPProperties()
            foreach ($addr in $props.UnicastAddresses) {
                if ($addr.Address.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork) {
                    $ipStr = $addr.Address.IPAddressToString
                    if (-not $ipStr.StartsWith("127.") -and -not $ipStr.StartsWith("169.254.")) {
                        $ips += $ipStr
                    }
                }
            }
        }
    } catch {
        # Fallback silently if network enumeration is restricted
    }
    return ($ips | Select-Object -Unique)
}

$TokenStatus = if ($env:AUTOCLIP_ACCESS_TOKEN) { "enabled (AUTOCLIP_ACCESS_TOKEN set)" } else { "disabled (set -AccessToken or AUTOCLIP_ACCESS_TOKEN for remote/tunnel use)" }

Write-Host ""
Write-Host "=== AutoClip Studio Backend (web mode) ===" -ForegroundColor Cyan
Write-Host "Listen       : http://${BindHost}:${Port}"
Write-Host "Local URL    : http://127.0.0.1:${Port}"
Write-Host "Health Check : http://127.0.0.1:${Port}/api/v1/health/"
Write-Host "FFmpeg       : $($env:AUTOCLIP_FFMPEG_PATH)"
Write-Host "FFprobe      : $($env:AUTOCLIP_FFPROBE_PATH)"
Write-Host "Access Token : $TokenStatus"

if ($Lan) {
    $LanIps = Get-LanIPv4Addresses
    Write-Host ""
    Write-Host "LAN / Mobile APK Mode Enabled (AUTOCLIP_MOBILE_ORIGINS=true):" -ForegroundColor Green
    if ($LanIps.Count -gt 0) {
        foreach ($ip in $LanIps) {
            Write-Host "  -> http://${ip}:${Port}"
        }
    } else {
        Write-Host "  -> No active non-loopback IPv4 detected; check Wi-Fi/Ethernet adapter or use an HTTPS tunnel."
    }
    Write-Host "Mobile Setup :"
    Write-Host "  1. Open AutoClip Studio APK -> Settings -> Backend Server Connection."
    Write-Host "  2. Enter one of the LAN URLs above (or your HTTPS tunnel URL)."
    Write-Host "  3. If Access Token is enabled, enter the same token and tap Test Connection."
    Write-Host "  4. Ensure Windows Firewall allows TCP port $Port on your private network."
}
Write-Host ""

Push-Location $RepoRoot
try {
    & $PythonExe -m uvicorn backend.main:app --host $BindHost --port $Port
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
