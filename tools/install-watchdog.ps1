# Windows login entry. Creating a shortcut uses the Shell COM object, but
# logging in only starts conhost + Node. No VBScript interpreter is required.
[CmdletBinding(DefaultParameterSetName='Help')]
param(
  [Parameter(ParameterSetName='Install')][switch]$Install,
  [Parameter(ParameterSetName='Remove')][switch]$Remove,
  [Parameter(ParameterSetName='Help')][Alias('h','-help')][switch]$Help,
  [Parameter(ParameterSetName='Help',Position=0)][ValidateSet('--help')][string]$HelpArgument
)

$ErrorActionPreference = 'Stop'
if (-not ($Install -or $Remove)) {
  Write-Output 'Usage: pwsh -File tools/install-watchdog.ps1 -Install | -Remove'
  Write-Output 'Install or disable the login watchdog. Neither operation starts or stops a running service.'
  exit 0
}

$startup = [Environment]::GetFolderPath('Startup')
if (-not $startup -or -not (Test-Path -LiteralPath $startup -PathType Container)) {
  throw 'No Windows Startup folder found.'
}
$installed = Join-Path $startup 'specialist-subagents-watchdog.lnk'
$oldEntries = @('specialist-subagents-watchdog.vbs', 'specialist-subagents-daemon.vbs')

function Disable-WatchdogEntry([string]$File) {
  if (-not (Test-Path -LiteralPath $File -PathType Leaf)) { return }
  $backup = "$File.disabled"
  if (Test-Path -LiteralPath $backup) {
    $backup = "$File.$([guid]::NewGuid().ToString('N')).disabled"
  }
  Move-Item -LiteralPath $File -Destination $backup
  Write-Output "Disabled $File"
}

if ($Remove) {
  Disable-WatchdogEntry $installed
} else {
  $repo = Split-Path -Parent $PSScriptRoot
  $watchdog = Join-Path $repo 'tools\watchdog.mjs'
  $nodeExe = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
  $conhost = Join-Path $env:SystemRoot 'System32\conhost.exe'
  foreach ($target in @($watchdog, $nodeExe, $conhost)) {
    if (-not (Test-Path -LiteralPath $target -PathType Leaf)) { throw "Missing $target" }
  }
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut($installed)
  $shortcut.TargetPath = $conhost
  $shortcut.Arguments = "--headless `"$nodeExe`" `"$watchdog`""
  $shortcut.WorkingDirectory = $repo
  $shortcut.Description = 'Watchdog for the specialist-subagents daemon'
  $shortcut.Save()
  Write-Output "Installed $installed"
}

# Retire both older startup methods only after the replacement is saved.
foreach ($entry in $oldEntries) { Disable-WatchdogEntry (Join-Path $startup $entry) }
