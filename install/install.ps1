<#
.SYNOPSIS
    Installs, updates or removes "Better Auto-Hide for Vivaldi" (Windows).

.DESCRIPTION
    Vivaldi loads its user interface from a file called window.html inside the
    version folder, e.g.
        %LOCALAPPDATA%\Vivaldi\Application\8.3.4191.47\resources\vivaldi\window.html
    This script
      1. finds every Vivaldi version folder,
      2. makes a one-time backup (window.html.sah-backup),
      3. copies smart-autohide.js / smart-autohide.css next to window.html,
      4. writes smart-autohide.config.js (installer options, e.g. -NoSettingsPage),
      5. adds two <script> lines (marked with <!-- smart-autohide -->) inside <body> of window.html.

    It is safe to run as often as you like. Every Vivaldi update creates a new
    version folder WITHOUT the mod - just run the script again, or use
    -RegisterAutoPatch once so Windows does it for you.

    Your settings are stored inside Vivaldi's profile and survive updates.

.PARAMETER VivaldiPath
    The "Application" folder that contains vivaldi.exe. Only needed for
    standalone/portable installs or unusual locations.

.PARAMETER NoSettingsPage
    Do not add the Better Auto-Hide section to Vivaldi's own settings page
    (Settings > Appearance). The settings stay reachable by right-clicking any
    screen edge. Remembered by -RegisterAutoPatch.

.PARAMETER Uninstall
    Removes the injected lines and the mod files from every version folder,
    and the scheduled task of -RegisterAutoPatch, which would bring them back.
    With -VivaldiPath, a task that patches another folder is kept.

.PARAMETER RegisterAutoPatch
    Creates a scheduled task (current user, no admin) that re-applies the
    patch at logon and every 2 hours, so Vivaldi updates do not remove the mod.

.PARAMETER UnregisterAutoPatch
    Only removes that scheduled task again. The mod itself stays installed.

.PARAMETER Quiet
    No output (used by the scheduled task).

.EXAMPLE
    .\install.ps1
.EXAMPLE
    .\install.ps1 -RegisterAutoPatch
.EXAMPLE
    .\install.ps1 -NoSettingsPage
.EXAMPLE
    .\install.ps1 -VivaldiPath "D:\Vivaldi Standalone\Application"
.EXAMPLE
    .\install.ps1 -Uninstall
#>
[CmdletBinding()]
param(
    [string]$VivaldiPath,
    [switch]$NoSettingsPage,
    [switch]$Uninstall,
    [switch]$RegisterAutoPatch,
    [switch]$UnregisterAutoPatch,
    [switch]$Quiet
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

# --- Configuration ----------------------------------------------------------

$Marker    = '<!-- smart-autohide -->'
$TaskName  = 'Vivaldi Smart Auto-Hide re-patch'
$RepoRoot  = Split-Path -Parent $PSScriptRoot          # install\ -> repository root
$SrcDir    = Join-Path $RepoRoot 'src'
$ModFiles  = @('smart-autohide.js', 'smart-autohide.css')
$CfgFile   = 'smart-autohide.config.js'
$CfgLine   = '<script src="smart-autohide.config.js"></script> ' + $Marker
$JsLine    = '<script src="smart-autohide.js"></script> ' + $Marker
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

# --- Helpers ----------------------------------------------------------------

function Say([string]$Text, [string]$Color = 'Gray') {
    if (-not $Quiet) { Write-Host $Text -ForegroundColor $Color }
}

function Get-DefaultAppDirs {
    $dirs = New-Object System.Collections.Generic.List[string]
    foreach ($base in @($env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)})) {
        if ($base) { $dirs.Add((Join-Path $base 'Vivaldi\Application')) }
    }
    # Installer registry entry (covers custom install locations).
    foreach ($hive in @('HKCU:', 'HKLM:')) {
        $key = "$hive\Software\Microsoft\Windows\CurrentVersion\App Paths\vivaldi.exe"
        try {
            $exe = (Get-ItemProperty -LiteralPath $key -ErrorAction Stop).'(default)'
            if ($exe) { $dirs.Add((Split-Path -Parent ($exe.Trim('"')))) }
        } catch { }
    }
    return @($dirs | Where-Object { Test-Path -LiteralPath $_ } | ForEach-Object { (Resolve-Path -LiteralPath $_).Path } | Select-Object -Unique)
}

function Get-VivaldiAppDirs {
    if ($VivaldiPath) {
        if (-not (Test-Path -LiteralPath $VivaldiPath)) { throw "Folder not found: $VivaldiPath" }
        return @((Resolve-Path -LiteralPath $VivaldiPath).Path)
    }
    return @(Get-DefaultAppDirs)
}

function Get-WindowHtmlFiles([string]$AppDir) {
    Get-ChildItem -LiteralPath $AppDir -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^\d+(\.\d+){1,3}$' } |
        Sort-Object { [version]$_.Name } -Descending |
        ForEach-Object { Join-Path $_.FullName 'resources\vivaldi\window.html' } |
        Where-Object { Test-Path -LiteralPath $_ }
}

function Remove-Injection([string]$Html, [string]$Nl) {
    $lines = $Html -split "\r?\n"
    ($lines | Where-Object { $_ -notlike "*$Marker*" }) -join $Nl
}

# Inserts $NewLines before the first line containing $Tag. Our lines always get lines of their
# own, so removing them later (by marker) never touches Vivaldi's own markup.
function Insert-Before([string[]]$Lines, [string]$Tag, [string[]]$NewLines) {
    $re = [regex]('(?i)' + [regex]::Escape($Tag))
    for ($i = 0; $i -lt $Lines.Count; $i++) {
        $m = $re.Match($Lines[$i])
        if (-not $m.Success) { continue }
        $out = New-Object System.Collections.Generic.List[string]
        for ($k = 0; $k -lt $i; $k++) { $out.Add($Lines[$k]) }
        $pre = $Lines[$i].Substring(0, $m.Index)
        if ($pre.Trim().Length -gt 0) {
            $out.Add($pre)
            foreach ($n in $NewLines) { $out.Add($n) }
            $out.Add($Lines[$i].Substring($m.Index))
        } else {
            foreach ($n in $NewLines) { $out.Add($n) }
            $out.Add($Lines[$i])
        }
        for ($k = $i + 1; $k -lt $Lines.Count; $k++) { $out.Add($Lines[$k]) }
        return ,$out.ToArray()
    }
    throw "window.html has an unexpected structure (no $Tag). Vivaldi may have changed - please open an issue."
}

function Add-Injection([string]$Html, [string]$Nl) {
    $lines = $Html -split "\r?\n"
    # Only <script> lines inside <body>, as in Vivaldi's "Modding Vivaldi" guide (the mod loads its CSS itself).
    $lines = Insert-Before $lines '</body>' @(('  ' + $CfgLine), ('  ' + $JsLine))
    return ($lines -join $Nl)
}

function Install-Into([string]$WindowHtml) {
    $dir    = Split-Path -Parent $WindowHtml
    $backup = "$WindowHtml.sah-backup"
    if (-not (Test-Path -LiteralPath $backup)) { Copy-Item -LiteralPath $WindowHtml -Destination $backup }

    foreach ($f in $ModFiles) {
        Copy-Item -LiteralPath (Join-Path $SrcDir $f) -Destination (Join-Path $dir $f) -Force
    }
    $settingsPage = 'true'
    if ($NoSettingsPage) { $settingsPage = 'false' }
    $cfg = "/* Written by install.ps1 - installer options for Better Auto-Hide. */`nwindow.SmartAutoHideConfig = { settingsPage: $settingsPage };`n"
    [System.IO.File]::WriteAllText((Join-Path $dir $CfgFile), $cfg, $Utf8NoBom)

    $html = [System.IO.File]::ReadAllText($WindowHtml)
    $nl = "`n"
    if ($html.Contains("`r`n")) { $nl = "`r`n" }
    $patched = Add-Injection (Remove-Injection $html $nl) $nl
    if ($patched -ne $html) {
        [System.IO.File]::WriteAllText($WindowHtml, $patched, $Utf8NoBom)
        return 'patched'
    }
    return 'up to date'
}

function Uninstall-From([string]$WindowHtml) {
    $dir  = Split-Path -Parent $WindowHtml
    $html = [System.IO.File]::ReadAllText($WindowHtml)
    $nl = "`n"
    if ($html.Contains("`r`n")) { $nl = "`r`n" }
    $clean = Remove-Injection $html $nl
    if ($clean -ne $html) { [System.IO.File]::WriteAllText($WindowHtml, $clean, $Utf8NoBom) }
    foreach ($f in ($ModFiles + $CfgFile)) {
        $p = Join-Path $dir $f
        if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force }
    }
    return 'removed'
}

function Register-AutoPatchTask {
    $psExe = (Get-Process -Id $PID).Path
    $taskArgs = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`" -Quiet"
    if ($VivaldiPath) { $taskArgs += " -VivaldiPath `"$VivaldiPath`"" }
    if ($NoSettingsPage) { $taskArgs += ' -NoSettingsPage' }

    # On Windows 11, "conhost --headless" avoids the console window flashing up.
    $exe = $psExe
    $build = [Environment]::OSVersion.Version.Build
    $conhost = Join-Path $env:WINDIR 'System32\conhost.exe'
    if ($build -ge 22000 -and (Test-Path -LiteralPath $conhost)) {
        $exe  = $conhost
        $taskArgs = "--headless `"$psExe`" $taskArgs"
    }

    $user      = "$env:USERDOMAIN\$env:USERNAME"
    $action    = New-ScheduledTaskAction -Execute $exe -Argument $taskArgs
    $atLogon   = New-ScheduledTaskTrigger -AtLogOn -User $user
    $every2h   = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(5)) -RepetitionInterval (New-TimeSpan -Hours 2)
    $settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 2)
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($atLogon, $every2h) `
        -Settings $settings -Principal $principal -Force `
        -Description 'Re-applies Better Auto-Hide after Vivaldi updates. Created by install.ps1 - remove with install.ps1 -UnregisterAutoPatch (only this task) or -Uninstall (the mod, too).' | Out-Null
    Say "Scheduled task '$TaskName' registered (at logon + every 2 hours)." 'Green'
    Say "Keep this folder where it is - the task runs: $PSCommandPath"
}

function Get-ComparablePath([string]$Path) {
    if (Test-Path -LiteralPath $Path) { $Path = (Resolve-Path -LiteralPath $Path).Path }
    return $Path.TrimEnd('\', '/')
}

# Would the task bring the mod back into the Vivaldi that is being uninstalled?
# A task with -VivaldiPath only patches that folder, one without patches the usual places.
function Test-TaskCoversUs($Task) {
    $taskArgs = [string]@($Task.Actions)[0].Arguments
    $taskHasPath = $taskArgs -match '-VivaldiPath "([^"]*)"'
    if ($taskHasPath) { $taskDirs = @($Matches[1]) }
    elseif (-not $VivaldiPath) { return $true }
    else { $taskDirs = @(Get-DefaultAppDirs) }
    if ($VivaldiPath) { $ourDirs = @($VivaldiPath) } else { $ourDirs = @(Get-DefaultAppDirs) }
    $ourDirs = @($ourDirs | ForEach-Object { Get-ComparablePath $_ })
    foreach ($d in $taskDirs) {
        if ($ourDirs -contains (Get-ComparablePath $d)) { return $true }
    }
    return $false
}

# -OnlyOurs: keep a task that patches another Vivaldi folder. Returns $false if removing it failed.
function Unregister-AutoPatchTask([switch]$OnlyOurs) {
    try {
        $task = @(Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)
        if ($task.Count -eq 0) {
            if (-not $OnlyOurs) { Say "No scheduled task '$TaskName' found." }
        } elseif ($OnlyOurs -and -not (Test-TaskCoversUs $task[0])) {
            Say "Scheduled task '$TaskName' kept, it belongs to another Vivaldi folder."
            Say '(To remove it as well: -UnregisterAutoPatch)'
        } else {
            Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
            Say "Scheduled task '$TaskName' removed." 'Green'
        }
        return $true
    } catch {
        Say "Could not remove the scheduled task: $($_.Exception.Message)" 'Yellow'
        return $false
    }
}

# --- Main -------------------------------------------------------------------

Say ''
Say 'Better Auto-Hide for Vivaldi' 'Cyan'
Say '---------------------------' 'Cyan'

if ($UnregisterAutoPatch -and -not $Uninstall) {
    $ok = Unregister-AutoPatchTask
    Say 'The mod itself was not touched. If it is installed, it stays until the next Vivaldi update.'
    if ($ok) { exit 0 } else { exit 1 }
}

$count = 0
$failed = 0

# First the task, then the mod: otherwise the task would bring the mod back.
if ($Uninstall) {
    if (-not (Unregister-AutoPatchTask -OnlyOurs:(-not $UnregisterAutoPatch))) { $failed++ }
}

if (-not $Uninstall) {
    foreach ($f in $ModFiles) {
        if (-not (Test-Path -LiteralPath (Join-Path $SrcDir $f))) { throw "Missing mod file: $(Join-Path $SrcDir $f)" }
    }
}

# @(...) matters: PowerShell turns a one-element array returned from a function
# into a plain string, which has no .Count in strict mode.
$appDirs = @(Get-VivaldiAppDirs)
if ($appDirs.Count -eq 0) {
    throw 'Vivaldi was not found. Use -VivaldiPath "<folder containing vivaldi.exe>".'
}

foreach ($appDir in $appDirs) {
    foreach ($wh in @(Get-WindowHtmlFiles $appDir)) {
        $version = Split-Path -Leaf (Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $wh)))
        try {
            if ($Uninstall) { $result = Uninstall-From $wh } else { $result = Install-Into $wh }
            Say ("  {0,-16} {1}" -f $version, $result) 'Green'
            $count++
        } catch [System.UnauthorizedAccessException] {
            Say ("  {0,-16} access denied - run as administrator (Vivaldi is installed for all users)" -f $version) 'Yellow'
            $failed++
        } catch {
            $msg = $_.Exception.Message
            if ($msg -match 'denied|verweigert') { $msg += ' - run as administrator (Vivaldi is installed for all users)' }
            Say ("  {0,-16} ERROR: {1}" -f $version, $msg) 'Red'
            $failed++
        }
    }
}

if ($count -eq 0 -and $failed -eq 0) {
    throw "No window.html found below: $($appDirs -join ', ')"
}

if ($RegisterAutoPatch -and -not $Uninstall) {
    try { Register-AutoPatchTask } catch { Say "Could not register the scheduled task: $($_.Exception.Message)" 'Yellow' }
}

if (Get-Process -Name 'vivaldi' -ErrorAction SilentlyContinue) {
    Say ''
    Say 'Vivaldi is running - restart it (close ALL windows) to apply the change.' 'Yellow'
}
if (-not $Uninstall -and $count -gt 0) {
    Say ''
    Say 'Done. Then: Vivaldi Settings > Appearance > turn OFF "UI Auto-hide".' 'Gray'
    if ($NoSettingsPage) {
        Say 'Better Auto-Hide settings: right-click any screen edge.' 'Gray'
    } else {
        Say 'Better Auto-Hide settings appear right below it (or right-click a screen edge).' 'Gray'
    }
}
if ($failed -gt 0) { exit 1 }
