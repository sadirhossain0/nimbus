# Installs the app people use now, the newest release from GitHub, and then the native one over it as an update would. For the checks only.
#   try-in-place.ps1 NAME NEW.exe NEW-VERSION REPOSITORY [FOLDER] [-Everyone]
# -Everyone: the current one was installed for everyone on the computer. The new one is for the person who gets it.
param($Name, $New, $Version, $Repo, $Folder, [switch]$Everyone)
$ErrorActionPreference = "Stop"
$uninstall = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall"
$to = if ($Folder) { $Folder } else { "$env:LOCALAPPDATA\Programs\$Name" }
$exe = "$to\$Name.exe"
$was_in = if ($Everyone) { "$env:ProgramFiles\$Name" } else { $to }
$ran = "$was_in\$Name.exe"
$id = if ($Name -eq "Nimbus TV") { "app.nimbus.tv" } else { "app.nimbus.desktop" }
$desk = "$([Environment]::GetFolderPath('Desktop'))\$Name.lnk"
$desk_was = if ($Everyone) { "$([Environment]::GetFolderPath('CommonDesktopDirectory'))\$Name.lnk" } else { $desk }
function Listed { @(Get-ChildItem $uninstall, "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall" | Get-ItemProperty | Where-Object { $_.DisplayName -like "$Name*" }) }
function Running($at) { Get-Process $Name -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $at } }
function Theirs { @(Get-ChildItem -Recurse -Force "$env:APPDATA\$Name" | ForEach-Object FullName | Sort-Object) }
function Wait($what, $until) { foreach ($i in 1..60) { if (& $until) { return }; Start-Sleep -Milliseconds 500 }; throw $what }

$old = Join-Path $env:RUNNER_TEMP ("old-" + $Name.Replace(" ", "-"))
if (!(Test-Path $old)) {
  gh release download --repo $Repo -p "*-Setup-*.exe" -D $old
  if ($LASTEXITCODE) { throw "the current app couldn't be fetched" }
}
$setup = (Get-ChildItem "$old\*.exe")[0].FullName
$p = Start-Process $setup -ArgumentList $(if ($Folder) { "/S /D=$Folder" } elseif ($Everyone) { "/S /allusers" } else { "/S" }) -PassThru; $p.WaitForExit()
if (!(Test-Path "$was_in\resources\app.asar")) { throw "the current app isn't at $was_in" }
if (!(Test-Path $desk_was)) { throw "no shortcut at $desk_was" }
$was = (Listed).DisplayVersion
# What it keeps for the person has to stay.
$kept = "$env:APPDATA\$Name\someone's.txt"
New-Item -ItemType Directory -Force (Split-Path $kept) | Out-Null
"kept" | Set-Content $kept

# It starts at login, as the current app writes that down (desktop/tray.js).
$logs = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
if ($Name -eq "Nimbus") { Set-ItemProperty $logs "electron.app.Nimbus" "`"$ran`" --hidden" }
Start-Process $ran
Wait "the current app didn't start" { Running $ran }
Start-Sleep 8
# What the app does (desktop/main.js): the installer starts, then the app closes.
$p = Start-Process (Resolve-Path $New).Path -ArgumentList "--updated /S --force-run" -PassThru
Start-Sleep 1
Get-Process $Name -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep 1
$theirs = Theirs
if (!$p.WaitForExit(180000)) { throw "the installer doesn't finish" }
if ($p.ExitCode) { Get-ChildItem $was_in, $to -ErrorAction SilentlyContinue | Select-Object -First 12 FullName | Out-Host; throw "the installer ended with $($p.ExitCode)" }
if (Test-Path "$was_in\resources\app.asar") { throw "the earlier app's files are still there" }
if (Test-Path "$was_in\Uninstall $Name.exe") { throw "the earlier uninstaller is still there" }
if (!(Test-Path $exe)) { throw "the new one isn't at $exe" }
$all = Listed
if ($all.Count -ne 1 -or $all[0].DisplayVersion -ne $Version) { throw "Windows lists: $($all | ForEach-Object { $_.DisplayName + ' ' + $_.DisplayVersion })" }
foreach ($l in $desk, "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\$Name.lnk") {
  if (!(Test-Path $l)) { throw "the shortcut $l is gone" }
  $goes = (New-Object -ComObject WScript.Shell).CreateShortcut($l).TargetPath
  if ($goes -ne $exe) { throw "$l goes to $goes" }
}
if (!(Test-Path $kept)) { throw "what the person had is gone" }
Wait "the new one wasn't started" { Running $exe }
Start-Sleep 5
if (!(Running $exe)) { throw "it closed by itself" }
# Someone who pinned the earlier one has this one under the same icon.
foreach ($l in $desk, "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\$Name.lnk") {
  Wait "$l isn't known as $id" { (New-Object -ComObject Shell.Application).Namespace((Split-Path $l)).ParseName((Split-Path $l -Leaf)).ExtendedProperty("System.AppUserModel.ID") -eq $id }
}
if ($Name -eq "Nimbus") {
  $k = Get-Item $logs
  if ($k.GetValue("electron.app.Nimbus") -or $k.GetValue($Name) -ne "`"$exe`" --hidden") { throw "it doesn't start at login as before: $($k.GetValueNames() -join ', ')" }
}
# It reads what the earlier one kept, and changes nothing there.
$changed = Compare-Object $theirs (Theirs)
if ($changed) { throw "the earlier app's folder changed: $($changed | ForEach-Object { $_.SideIndicator + $_.InputObject })" }
Running $exe | Stop-Process -Force
Start-Sleep 2
$p = Start-Process "$to\Uninstall.exe" -ArgumentList "/S" -PassThru; $p.WaitForExit()
Wait "it can't be removed" { !(Test-Path $exe) -and !(Listed) }
"$Name $was, replaced by the native $Version and removed again, from $was_in in $to"
