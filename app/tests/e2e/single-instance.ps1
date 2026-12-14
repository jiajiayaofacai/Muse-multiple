# Windows PowerShell 5.1. Run against a dedicated Debug build on an interactive desktop.
param([string]$Binary = "$PSScriptRoot/../../src-tauri/target/debug/muse-multiple.exe")
$ErrorActionPreference = 'Stop'
$exe = Get-Item -LiteralPath $Binary
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT -or $exe.Directory.Name -ne 'debug' -or $exe.Name -ne 'muse-multiple.exe') {
    throw 'Use the dedicated Windows Debug build.'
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
        while ((h = FindWindowEx(IntPtr.Zero, h, "Tauri Window", "Muse-multiple")) != IntPtr.Zero) {
            uint owner;
            GetWindowThreadProcessId(h, out owner);
            if (owner == pid) return h;
        }
        return IntPtr.Zero;
    }
}
'@
$scratch = if ($env:PI_SCRATCH_DIR) { $env:PI_SCRATCH_DIR } else { [IO.Path]::GetTempPath() }
$root = Join-Path $scratch (New-Guid).ToString()
$children = [Collections.Generic.List[Diagnostics.Process]]::new()
$daily = @(Get-Process -Name muse-multiple -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
function Start-Workspace {
    # Process.Start retains the handle needed for reliable ExitCode on Windows PowerShell 5.1.
    $info = [Diagnostics.ProcessStartInfo]::new($exe.FullName)
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.EnvironmentVariables['MUSE_MULTIPLE_M0_DATA_DIR'] = $data
    $info.EnvironmentVariables['MUSE_MULTIPLE_M0_DEBUG'] = '1'
    $process = [Diagnostics.Process]::Start($info)
    $children.Add($process)
    return $process
}
function Wait-For($description, [scriptblock]$condition) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (-not (& $condition)) {
        if ($timer.Elapsed.TotalSeconds -ge 15) { throw "Timed out waiting for $description" }
        Start-Sleep -Milliseconds 50
    }
}
function Assert-Wake($owner, [IntPtr]$handle, $scenario) {
    $second = Start-Workspace
    if (-not $second.WaitForExit(15000) -or $second.ExitCode -ne 0) {
        throw 'A duplicate launch did not hand off and exit cleanly.'
    }
    Wait-For "$scenario owner restored" {
        -not $owner.HasExited -and [MuseWindow]::Shell($owner.Id) -eq $handle -and
            [MuseWindow]::IsWindowVisible($handle) -and -not [MuseWindow]::IsIconic($handle)
    }
    "PASS $scenario restored original PID=$($owner.Id) HWND=$handle, duplicate exit=$($second.ExitCode)"
}
function Close-Shell([IntPtr]$handle) {
    if (-not [MuseWindow]::PostMessageW($handle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) {
        throw 'Could not request shell close.'
    }
}
try {
    $data = (New-Item -ItemType Directory -Path (Join-Path $root 'profile') -Force).FullName
    $settingsPath = Join-Path $data 'settings.json'
    $settings = @{closeBehavior='exit'; theme='system'; uiZoomPercent=100; webZoomPercent=100; autoSleepMinutes=15; proxy=@{enabled=$false; scheme='http'; host=''; port=0}}
    [IO.File]::WriteAllText($settingsPath, ($settings | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))

    $first = Start-Workspace
    Wait-For 'first shell visible' { [MuseWindow]::IsWindowVisible([MuseWindow]::Shell($first.Id)) }
    $handle = [MuseWindow]::Shell($first.Id)
    # Exercise the first visible frame, without a startup grace period.
    if (-not [MuseWindow]::ShowWindowAsync($handle, 6)) { throw 'Could not request minimize.' }
    Wait-For 'first shell minimized' { [MuseWindow]::IsIconic($handle) }
    Assert-Wake $first $handle 'minimized'
    Close-Shell $handle
    if (-not $first.WaitForExit(15000) -or $first.ExitCode -ne 0) { throw 'Exit-mode shell did not exit cleanly.' }
    'PASS exit mode releases the workspace'

    $settings.closeBehavior = 'tray'
    [IO.File]::WriteAllText($settingsPath, ($settings | ConvertTo-Json -Depth 4), [Text.UTF8Encoding]::new($false))
    $tray = Start-Workspace
    Wait-For 'tray-mode shell visible' { [MuseWindow]::IsWindowVisible([MuseWindow]::Shell($tray.Id)) }
    $trayHandle = [MuseWindow]::Shell($tray.Id)
    Close-Shell $trayHandle
    Wait-For 'shell hidden to tray while process stays alive' {
        -not $tray.HasExited -and [MuseWindow]::Shell($tray.Id) -eq $trayHandle -and -not [MuseWindow]::IsWindowVisible($trayHandle)
    }
    Assert-Wake $tray $trayHandle 'tray-hidden'
} finally {
    foreach ($p in $children) {
        if (-not $p.HasExited) {
            & "$env:SystemRoot\System32\taskkill.exe" /PID $p.Id /T /F | Out-Null
            if ($LASTEXITCODE -notin 0,128 -or -not $p.WaitForExit(5000)) { throw "Cannot stop scratch process $($p.Id)" }
        }
        $p.Dispose()
    }
    foreach ($id in $daily) {
        if (-not (Get-Process -Id $id -ErrorAction SilentlyContinue)) { throw 'An unrelated existing app exited during the scratch test.' }
    }
    Wait-For 'scratch ports released' { -not (Get-NetTCPConnection -State Listen -LocalPort 1420,9224 -ErrorAction SilentlyContinue) }
    if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
'PASS scratch processes and ports released, existing processes preserved'
