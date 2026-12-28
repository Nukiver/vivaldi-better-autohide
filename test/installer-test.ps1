<#
  Tests install\install.ps1 against a fake Vivaldi folder (no real Vivaldi needed).
  Runs in Windows PowerShell 5.1 and PowerShell 7:   .\test\installer-test.ps1
  Exit code 0 = all passed.
#>
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$Root    = Split-Path -Parent $PSScriptRoot
$Install = Join-Path $Root 'install\install.ps1'
$Work    = Join-Path ([System.IO.Path]::GetTempPath()) ('sah-test-' + [guid]::NewGuid().ToString('N'))
$script:Pass = 0
$script:Fail = 0

function Check([string]$Name, [bool]$Ok) {
    if ($Ok) { $script:Pass++; Write-Host "  [ok]   $Name" -ForegroundColor Green }
    else     { $script:Fail++; Write-Host "  [FAIL] $Name" -ForegroundColor Red }
}

function Invoke-Installer([string[]]$Arguments) {
    # Run in a child process, like install.cmd does, and return its exit code.
    $exe = (Get-Process -Id $PID).Path
    & $exe -NoProfile -ExecutionPolicy Bypass -File $Install @Arguments | Out-Null
    return $LASTEXITCODE
}

function Count-Marker([string]$Path) {
    return @(Get-Content -LiteralPath $Path | Where-Object { $_ -like '*<!-- smart-autohide -->*' }).Count
}

function Test-Task {
    return [bool](Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue)
}

$realLocalAppData = $env:LOCALAPPDATA
$cleanTask = $false
$original = "<!-- Vivaldi window document -->`r`n<!DOCTYPE html>`r`n<html>`r`n<head>`r`n  <meta charset=`"utf-8`">`r`n</head>`r`n<body>`r`n</body>`r`n</html>`r`n"

try {
    Write-Host "Windows layout (Application\<version>\resources\vivaldi)"
    $app = Join-Path $Work 'Vivaldi\Application'
    $dir = Join-Path $app '8.3.4191.47\resources\vivaldi'
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    $wh = Join-Path $dir 'window.html'
    [System.IO.File]::WriteAllText($wh, $original)

    # Exactly ONE install folder: this used to crash with "The property 'Count' cannot be found".
    Check 'install succeeds (single install folder)' ((Invoke-Installer @('-VivaldiPath', $app)) -eq 0)
    Check 'second run succeeds (idempotent)'        ((Invoke-Installer @('-VivaldiPath', $app)) -eq 0)
    Check 'mod files copied' ((Test-Path (Join-Path $dir 'smart-autohide.js')) -and (Test-Path (Join-Path $dir 'smart-autohide.css')) -and (Test-Path (Join-Path $dir 'smart-autohide.config.js')))
    Check 'exactly two lines injected' ((Count-Marker $wh) -eq 2)
    $text = [System.IO.File]::ReadAllText($wh)
    Check 'only <script> lines, nothing in <head>' (($text.IndexOf('smart-autohide.css') -lt 0) -and ($text.IndexOf('smart-autohide.js') -gt $text.IndexOf('<body>')))
    Check 'config before the mod, both in <body>' (($text.IndexOf('<body>') -lt $text.IndexOf('smart-autohide.config.js')) -and ($text.IndexOf('smart-autohide.config.js') -lt $text.IndexOf('"smart-autohide.js"')))
    Check 'CRLF line endings kept' ($text.Contains("`r`n") -and -not ($text -match "[^`r]`n"))
    Check 'no BOM written' ([System.IO.File]::ReadAllBytes($wh)[0] -ne 0xEF)
    Check 'backup of the original' ([System.IO.File]::ReadAllText("$wh.sah-backup") -eq $original)
    Check 'settings page on by default' ((Get-Content (Join-Path $dir 'smart-autohide.config.js') -Raw) -match 'settingsPage: true')

    Check '-NoSettingsPage succeeds' ((Invoke-Installer @('-VivaldiPath', $app, '-NoSettingsPage')) -eq 0)
    Check '-NoSettingsPage written'  ((Get-Content (Join-Path $dir 'smart-autohide.config.js') -Raw) -match 'settingsPage: false')
    Check 'still two lines'          ((Count-Marker $wh) -eq 2)

    Write-Host "Two version folders (old one kept after an update)"
    $dir2 = Join-Path $app '8.4.4244.3\resources\vivaldi'
    New-Item -ItemType Directory -Path $dir2 -Force | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $dir2 'window.html'), $original)
    Check 'install succeeds (two folders)' ((Invoke-Installer @('-VivaldiPath', $app)) -eq 0)
    Check 'both folders patched' (((Count-Marker $wh) -eq 2) -and ((Count-Marker (Join-Path $dir2 'window.html')) -eq 2))

    Write-Host "One-line (minified) window.html"
    $one = Join-Path $Work 'One\Application\9.0.0.1\resources\vivaldi'
    New-Item -ItemType Directory -Path $one -Force | Out-Null
    $oneHtml = Join-Path $one 'window.html'
    [System.IO.File]::WriteAllText($oneHtml, '<html><head><meta charset="utf-8"></head><body><div id="app"></div></body></html>')
    $oneApp = Join-Path $Work 'One\Application'
    Invoke-Installer @('-VivaldiPath', $oneApp) | Out-Null
    Invoke-Installer @('-VivaldiPath', $oneApp) | Out-Null
    $oneText = [System.IO.File]::ReadAllText($oneHtml)
    Check 'two lines, own markup kept' (((Count-Marker $oneHtml) -eq 2) -and $oneText.Contains('<div id="app">') -and $oneText.Contains('<meta charset'))

    Write-Host "Uninstall"
    Check 'uninstall succeeds' ((Invoke-Installer @('-VivaldiPath', $app, '-Uninstall')) -eq 0)
    Check 'original restored exactly' ([System.IO.File]::ReadAllText($wh) -eq $original)
    Check 'mod files removed' (-not (Test-Path (Join-Path $dir 'smart-autohide.js')) -and -not (Test-Path (Join-Path $dir 'smart-autohide.config.js')))

    # The task name is fixed, so this part would replace a real one. CI never has one.
    $task = 'Vivaldi Smart Auto-Hide re-patch'
    if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
        Write-Host "Auto-patch task: SKIPPED, this computer has a real one"
    } else {
        Write-Host "Auto-patch task and uninstall"
        $cleanTask = $true
        Check 'register succeeds' ((Invoke-Installer @('-VivaldiPath', $app, '-RegisterAutoPatch')) -eq 0)
        Check 'task created' (Test-Task)
        Check 'uninstall of another Vivaldi succeeds' ((Invoke-Installer @('-VivaldiPath', $oneApp, '-Uninstall')) -eq 0)
        Check 'its mod is gone, the task is kept' (((Count-Marker $oneHtml) -eq 0) -and (Test-Task))
        Check 'uninstall succeeds' ((Invoke-Installer @('-VivaldiPath', "$app\", '-Uninstall')) -eq 0)
        Check 'mod and task removed' (((Count-Marker $wh) -eq 0) -and -not (Test-Task))

        Invoke-Installer @('-VivaldiPath', $app, '-RegisterAutoPatch') | Out-Null
        Check '-UnregisterAutoPatch succeeds' ((Invoke-Installer @('-VivaldiPath', $app, '-UnregisterAutoPatch')) -eq 0)
        Check 'only the task is removed, the mod stays' (((Count-Marker $wh) -eq 2) -and -not (Test-Task))
        Invoke-Installer @('-VivaldiPath', $oneApp, '-UnregisterAutoPatch') | Out-Null
        Check '-UnregisterAutoPatch installs nothing' ((Count-Marker $oneHtml) -eq 0)

        # A task registered without -VivaldiPath covers the usual places, e.g. %LOCALAPPDATA%\Vivaldi.
        $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument '/c rem -Quiet'
        Register-ScheduledTask -TaskName $task -Action $action | Out-Null
        Invoke-Installer @('-VivaldiPath', $oneApp, '-Uninstall') | Out-Null
        Check 'uninstall elsewhere keeps the usual task' (Test-Task)
        $env:LOCALAPPDATA = $Work
        Invoke-Installer @('-VivaldiPath', $app, '-Uninstall') | Out-Null
        Check 'uninstall in a usual place removes it' (-not (Test-Task))
    }

    Write-Host "Errors"
    Check 'missing Vivaldi fails' ((Invoke-Installer @('-VivaldiPath', (Join-Path $Work 'nothing'))) -ne 0)
}
finally {
    $env:LOCALAPPDATA = $realLocalAppData
    if ($cleanTask -and (Test-Task)) { Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host ""
Write-Host "$($script:Pass) passed, $($script:Fail) failed"
if ($script:Fail -gt 0) { exit 1 }
exit 0
