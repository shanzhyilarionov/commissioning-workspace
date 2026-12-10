#Requires -Version 7
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (-not $IsWindows) {
  throw 'Windows package verification must run on Windows.'
}

Set-Location (Join-Path $PSScriptRoot '..')

$config = Get-Content -Raw 'src-tauri/tauri.conf.json' | ConvertFrom-Json
$productName = $config.productName
$identifier = $config.identifier
$expectedVersion = [version]$config.version

$installers = @(Get-ChildItem 'src-tauri/target/release/bundle/nsis' -Filter '*-setup.exe')
if ($installers.Count -ne 1) {
  throw "Expected exactly one NSIS installer, found $($installers.Count)."
}
$installer = $installers[0]
if ($installer.Name -notlike "*_$($config.version)_x64-setup.exe") {
  throw "Unexpected installer name: $($installer.Name)"
}
Write-Host "Installer: $($installer.Name) ($([math]::Round($installer.Length / 1MB, 1)) MB)"

$uninstallRoot = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
function Get-UninstallEntry {
  Get-ChildItem $uninstallRoot -ErrorAction SilentlyContinue |
    Get-ItemProperty |
    Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -eq $productName }
}

function Wait-Until([scriptblock]$Condition, [int]$Seconds, [string]$Description) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while (-not (& $Condition)) {
    if ((Get-Date) -gt $deadline) {
      throw "Timed out after $Seconds seconds waiting for: $Description"
    }
    Start-Sleep -Milliseconds 500
  }
}

if (Get-UninstallEntry) {
  throw "$productName is already installed on this machine."
}

$installDir = Join-Path ([IO.Path]::GetTempPath()) 'cw-install'
Remove-Item $installDir -Recurse -Force -ErrorAction SilentlyContinue

# Install silently, as an IT deployment would. /D must be the last argument and unquoted.
$install = Start-Process -FilePath $installer.FullName -ArgumentList '/S', "/D=$installDir" -Wait -PassThru
if ($install.ExitCode -ne 0) {
  throw "Installer exited with code $($install.ExitCode)."
}

$executables = @(Get-ChildItem $installDir -Filter '*.exe' | Where-Object Name -ne 'uninstall.exe')
if ($executables.Count -ne 1) {
  throw "Expected one application executable in $installDir, found: $($executables.Name -join ', ')"
}
$executable = $executables[0]
$fileVersion = [version]$executable.VersionInfo.FileVersion
if ($fileVersion.Major -ne $expectedVersion.Major -or
    $fileVersion.Minor -ne $expectedVersion.Minor -or
    $fileVersion.Build -ne $expectedVersion.Build) {
  throw "Executable version $fileVersion does not match $expectedVersion."
}
Write-Host "Installed: $($executable.FullName) (version $fileVersion)"

$entry = Get-UninstallEntry
if (-not $entry) {
  throw 'The installer did not register an uninstall entry.'
}
if ([version]$entry.DisplayVersion -ne $expectedVersion) {
  throw "Uninstall entry version $($entry.DisplayVersion) does not match $expectedVersion."
}
Write-Host "Uninstall entry: $($entry.DisplayName) $($entry.DisplayVersion)"

$startMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$shortcuts = @(Get-ChildItem $startMenu -Recurse -Filter "$productName.lnk")
if ($shortcuts.Count -lt 1) {
  throw 'The installer did not create a Start menu shortcut.'
}
Write-Host "Start menu shortcut: $($shortcuts[0].FullName)"

$dataDir = Join-Path $env:APPDATA $identifier
$localDataDir = Join-Path $env:LOCALAPPDATA $identifier
$automaticBackups = Join-Path $localDataDir 'backups\automatic'

$app = Start-Process -FilePath $executable.FullName -PassThru
try {
  # The first launch runs an automatic backup on the backend, which reads the
  # same database the frontend creates, so a backup proves both share one store.
  Wait-Until {
    $app.HasExited -or @(Get-ChildItem $automaticBackups -Filter '*.cwb' -ErrorAction SilentlyContinue).Count -gt 0
  } 60 'the first automatic backup'
  Start-Sleep -Seconds 5
  if ($app.HasExited) {
    throw "The application exited during startup with code $($app.ExitCode)."
  }
} finally {
  Write-Host 'Files created by the launch:'
  foreach ($directory in @($dataDir, $localDataDir)) {
    Get-ChildItem $directory -Recurse -File -ErrorAction SilentlyContinue |
      Where-Object FullName -notmatch '\\EBWebView\\' |
      ForEach-Object { Write-Host "  $($_.FullName)" }
  }
  if (-not $app.HasExited) {
    Stop-Process -Id $app.Id -Force
    $app.WaitForExit()
  }
}

if (-not (Test-Path (Join-Path $dataDir 'commissioning-workspace.db'))) {
  throw "The workspace database was not created in $dataDir."
}
$backupCount = @(Get-ChildItem $automaticBackups -Filter '*.cwb').Count
if ($backupCount -ne 1) {
  throw "Expected exactly one automatic backup after first launch, found $backupCount."
}
Write-Host 'Startup smoke test passed.'

# WebView2 helper processes can outlive the main process briefly and hold files open.
Wait-Until {
  -not (Get-Process -ErrorAction SilentlyContinue | Where-Object {
      $_.Path -and $_.Path.StartsWith($installDir, [StringComparison]::OrdinalIgnoreCase)
    })
} 30 'application processes to exit'

# The NSIS uninstaller relaunches itself from a temporary copy, so wait for the result.
$uninstall = Start-Process -FilePath (Join-Path $installDir 'uninstall.exe') -ArgumentList '/S' -Wait -PassThru
if ($uninstall.ExitCode -ne 0) {
  throw "Uninstaller exited with code $($uninstall.ExitCode)."
}
Wait-Until { -not (Test-Path $executable.FullName) -and -not (Get-UninstallEntry) } 60 'the uninstaller to finish'
if (@(Get-ChildItem $startMenu -Recurse -Filter "$productName.lnk").Count -ne 0) {
  throw 'The uninstaller left a Start menu shortcut behind.'
}
Write-Host 'Uninstall verified.'
