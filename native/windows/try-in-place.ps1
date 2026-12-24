# Installs the app people use now, the newest release from GitHub, and then the native one over it as an update would. For the checks only.
#   try-in-place.ps1 NAME NEW.exe NEW-VERSION REPOSITORY [FOLDER]
param($Name, $New, $Version, $Repo, $Folder)
$ErrorActionPreference = "Stop"
$uninstall = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall"
$to = if ($Folder) { $Folder } else { "$env:LOCALAPPDATA\Programs\$Name" }
$exe = "$to\$Name.exe"
$desk = "$([Environment]::GetFolderPath('Desktop'))\$Name.lnk"
function Listed { @(Get-ChildItem $uninstall | Get-ItemProperty | Where-Object { $_.DisplayName -like "$Name*" }) }
function Running { Get-Process $Name -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe } }
function Wait($what, $until) { foreach ($i in 1..60) { if (& $until) { return }; Start-Sleep -Milliseconds 500 }; throw $what }

$old = Join-Path $env:RUNNER_TEMP ("old-" + $Name.Replace(" ", "-"))
if (!(Test-Path $old)) {
  gh release download --repo $Repo -p "*-Setup-*.exe" -D $old
  if ($LASTEXITCODE) { throw "the current app couldn't be fetched" }
}
$setup = (Get-ChildItem "$old\*.exe")[0].FullName
$p = Start-Process $setup -ArgumentList $(if ($Folder) { "/S /D=$Folder" } else { "/S" }) -PassThru; $p.WaitForExit()
if (!(Test-Path "$to\resources\app.asar")) { throw "the current app isn't at $to" }
if (!(Test-Path $desk)) { throw "no shortcut at $desk" }
$was = (Listed).DisplayVersion
# What it keeps for the person has to stay.
$kept = "$env:APPDATA\$Name\someone's.txt"
New-Item -ItemType Directory -Force (Split-Path $kept) | Out-Null
"kept" | Set-Content $kept

Start-Process $exe
Wait "the current app didn't start" { Running }
Start-Sleep 8
# What the app does (desktop/main.js): the installer starts, then the app closes.
$p = Start-Process (Resolve-Path $New).Path -ArgumentList "--updated /S --force-run" -PassThru
Start-Sleep 1
Get-Process $Name -ErrorAction SilentlyContinue | Stop-Process -Force
if (!$p.WaitForExit(180000)) { throw "the installer doesn't finish" }
if ($p.ExitCode) { throw "the installer ended with $($p.ExitCode)" }
if (Test-Path "$to\resources\app.asar") { throw "the earlier app's files are still there" }
if (Test-Path "$to\Uninstall $Name.exe") { throw "the earlier uninstaller is still there" }
if (!(Test-Path $exe)) { throw "the new one isn't at $exe" }
$all = Listed
if ($all.Count -ne 1 -or $all[0].DisplayVersion -ne $Version) { throw "Windows lists: $($all | ForEach-Object { $_.DisplayName + ' ' + $_.DisplayVersion })" }
foreach ($l in $desk, "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\$Name.lnk") {
  if (!(Test-Path $l)) { throw "the shortcut $l is gone" }
  $goes = (New-Object -ComObject WScript.Shell).CreateShortcut($l).TargetPath
  if ($goes -ne $exe) { throw "$l goes to $goes" }
}
if (!(Test-Path $kept)) { throw "what the person had is gone" }
Wait "the new one wasn't started" { Running }
Start-Sleep 5
if (!(Running)) { throw "it closed by itself" }

Running | Stop-Process -Force
Start-Sleep 2
$p = Start-Process "$to\Uninstall.exe" -ArgumentList "/S" -PassThru; $p.WaitForExit()
Wait "it can't be removed" { !(Test-Path $exe) -and !(Listed) }
"$Name $was, replaced by the native $Version and removed again, in $to"
