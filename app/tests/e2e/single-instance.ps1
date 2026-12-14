# Windows per-profile single-instance / tray wake regression
# Run with PowerShell on a Windows desktop after cargo build (debug).
param([string]$Binary = "$PSScriptRoot/../../src-tauri/target/debug/muse-multiple.exe")
$ErrorActionPreference = 'Stop'
$exe = Get-Item -LiteralPath $Binary
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT -or $exe.Directory.Name -ne 'debug' -or $exe.Name -ne 'muse-multiple.exe') {
    throw 'Use the dedicated Windows debug build; this test creates only a scratch profile.'
}
if (Get-NetTCPConnection -State Listen -LocalPort 1420,9224 -ErrorAction SilentlyContinue) {
    throw 'The local development or debug port is occupied.'
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class MuseWindow {
    [DllImport("user32", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32")] public static extern bool IsIconic(IntPtr window);
    [DllImport("user32")] public static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32")] public static extern bool PostMessageW(IntPtr window, uint msg, IntPtr w, IntPtr l);
    public static IntPtr Shell(int pid) {
        var h = IntPtr.Zero;
        while ((h = FindWindowEx(IntPtr.Zero, h, null, "Muse-multiple")) != IntPtr.Zero) {
            uint owner;
            GetWindowThreadProcessId(h, out owner);
            if (owner == pid) return h;
        }
        return IntPtr.Zero;
    }
}
'@
if ($env:PI_SCRATCH_DIR) { $scratch = $env:PI_SCRATCH_DIR } else { $scratch = [IO.Path]::GetTempPath() }
if (!(Test-Path -LiteralPath $scratch)) { throw 'Scratch root does not exist.' }
 $root = Join-Path $scratch (New-Guid).ToString()
$children = [Collections.Generic.List[Diagnostics.Process]]::new()
$daily = @(Get-Process -Name muse-multiple -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
function Start-Workspace {
    $previousData = [Environment]::GetEnvironmentVariable('MUSE_MULTIPLE_M0_DATA_DIR', 'Process')
    $previousDebug = [Environment]::GetEnvironmentVariable('MUSE_MULTIPLE_M0_DEBUG', 'Process')
    try {
        [Environment]::SetEnvironmentVariable('MUSE_MULTIPLE_M0_DATA_DIR', $data, 'Process')
        [Environment]::SetEnvironmentVariable('MUSE_MULTIPLE_M0_DEBUG', '1', 'Process')
        $p = Start-Process -FilePath $exe.FullName -PassThru
        $children.Add($p)
        return $p
    } finally {
        [Environment]::SetEnvironmentVariable('MUSE_MULTIPLE_M0_DATA_DIR', $previousData, 'Process')
        [Environment]::SetEnvironmentVariable('MUSE_MULTIPLE_M0_DEBUG', $previousDebug, 'Process')
    }
}
function Wait-For($description, [scriptblock]$condition) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (-not (& $condition)) {
        if ($timer.Elapsed.TotalSeconds -ge 15) { throw "Timed out: $description" }
        Start-Sleep -Milliseconds 60
    }
}
function Open-Again {
    Write-Host 'Starting duplicate with same scratch root'
    $second = Start-Workspace
    if (-not $second.WaitForExit(15000) -or $second.ExitCode -ne 0) {
        throw 'A duplicate launch did not hand off and exit cleanly.'
    }
}
function Close-Shell($handle) {
    if (-not [MuseWindow]::PostMessageW($handle, 0x0010, 0, 0)) {
        throw 'Could not request shell close.'
    }
}
try {
    $data = (New-Item -ItemType Directory -Path (Join-Path $root 'profile') -Force).FullName
    $settingsPath = Join-Path $data 'settings.json'
    $json = @{closeBehavior='exit'; theme='system'; uiZoomPercent=100; webZoomPercent=100; autoSleepMinutes=15; proxy=@{enabled=$false; scheme='http'; host=''; port=0}} | ConvertTo-Json -Depth 4
    [IO.File]::WriteAllText($settingsPath, $json, [Text.UTF8Encoding]::new($false))
    Write-Host 'First shell is starting'
    $first = Start-Workspace
    Write-Host ('First shell ready: ' + $first.Id)
    Wait-For 'first shell visible' { [MuseWindow]::IsWindowVisible([MuseWindow]::Shell($first.Id)) }
    $handle = [MuseWindow]::Shell($first.Id)
    [void][MuseWindow]::ShowWindowAsync($handle, 6) # SW_MINIMIZE
    Write-Host 'First shell minimized'
    Wait-For 'first shell minimized' { [MuseWindow]::IsIconic($handle) }
    Open-Again
    Wait-For 'same shell restored from a second launch' {
        [MuseWindow]::Shell($first.Id) -eq $handle -and [MuseWindow]::IsWindowVisible($handle) -and -not [MuseWindow]::IsIconic($handle)
    }
    Write-Host 'Minimized-window wake verified'

    Close-Shell $handle
    if (-not $first.WaitForExit(15000) -or $first.ExitCode -ne 0) { throw 'Exit-mode shell did not exit.' }
    $settings = Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json
    $settings.closeBehavior = 'tray'
    $json = $settings | ConvertTo-Json -Depth 8
    [IO.File]::WriteAllText($settingsPath, $json, [Text.UTF8Encoding]::new($false))
    $tray = Start-Workspace
    Write-Host 'Tray-mode shell is starting'
    Wait-For 'tray-mode shell visible' { [MuseWindow]::IsWindowVisible([MuseWindow]::Shell($tray.Id)) }
    Write-Host 'Tray-mode shell ready'
    $trayHandle = [MuseWindow]::Shell($tray.Id)
    Close-Shell $trayHandle
    Wait-For 'shell hidden to tray while process stays alive' { -not [MuseWindow]::IsWindowVisible($trayHandle) -and -not $tray.HasExited }
    Open-Again
    Wait-For 'same tray process restored from a second launch' {
        [MuseWindow]::Shell($tray.Id) -eq $trayHandle -and [MuseWindow]::IsWindowVisible($trayHandle)
    }
    Write-Host 'Tray-hidden shell second-launch wake verified'
    'PASS: duplicate launch wakes the existing profile process; minimize and tray restoration preserve the same window.'
} finally {
    foreach ($p in $children) {
        if (-not $p.HasExited) {
            $killer = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\taskkill.exe') -ArgumentList @('/PID', [string]$p.Id, '/T', '/F') -WindowStyle Hidden -PassThru -Wait
            if ($killer.ExitCode -notin 0, 128) { throw "Unable to stop scratch process tree $($p.Id)" }
            [void]$p.WaitForExit(5000)
        }
        $p.Dispose()
    }
    foreach ($id in $daily) {
        if (-not (Get-Process -Id $id -ErrorAction SilentlyContinue)) { throw 'An unrelated existing app exited during the scratch test.' }
    }
    if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
