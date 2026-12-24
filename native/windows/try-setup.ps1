# Installs a test version, updates it while it runs, the way the app does it, and removes it again.
#   try-setup.ps1 NAME OLD.exe NEW.exe NEW-VERSION [FOLDER]
param($Name, $Old, $New, $Version, $Folder)
$ErrorActionPreference = "Stop"
$key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$Name"
$to = if ($Folder) { $Folder } else { "$env:LOCALAPPDATA\Programs\$Name" }
$exe = "$to\$Name.exe"
function Setup($file, $words) { $p = Start-Process (Resolve-Path $file).Path -ArgumentList $words -PassThru; $p.WaitForExit(); if ($p.ExitCode) { throw "$file $words ended with $($p.ExitCode)" } }
function Running { Get-Process $Name -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe } }
function Wait($what, $until) { foreach ($i in 1..40) { if (& $until) { return }; Start-Sleep -Milliseconds 500 }; throw $what }

# With a folder, /D comes last and without quotes.
Setup $Old $(if ($Folder) { "/S /D=$Folder" } else { "/S" })
if (!(Test-Path $exe)) { throw "it isn't at $exe" }
if ((Get-ItemProperty $key).InstallLocation -ne $to) { throw "Windows has the wrong folder" }
$was = (Get-ItemProperty $key).DisplayVersion
foreach ($l in "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\$Name.lnk", "$([Environment]::GetFolderPath('Desktop'))\$Name.lnk") { if (!(Test-Path $l)) { throw "no shortcut at $l" } }
Remove-Item "$([Environment]::GetFolderPath('Desktop'))\$Name.lnk"
"mine" | Set-Content "$to\someone's own.txt"

Start-Process $exe
Wait "it didn't start" { Running }
Start-Sleep 5
if (!(Running)) { throw "it closed by itself" }
# The installer starts first, and has to wait until the app is closed.
$p = Start-Process (Resolve-Path $New).Path -ArgumentList "--updated /S --force-run" -PassThru
Start-Sleep 3
if ($p.HasExited) { throw "it didn't wait for the app" }
$first = (Running).Id
Running | Stop-Process -Force
$p.WaitForExit()
if ($p.ExitCode) { throw "the update ended with $($p.ExitCode)" }
$is = (Get-ItemProperty $key).DisplayVersion
if ($is -ne $Version) { throw "still $is" }
Wait "the new version wasn't started" { (Running) -and !($first -contains (Running).Id) }
if (Test-Path "$([Environment]::GetFolderPath('Desktop'))\$Name.lnk") { throw "the update put a shortcut back that was thrown away" }

Running | Stop-Process -Force
Start-Sleep 2
Setup "$to\Uninstall.exe" "/S"
# It goes on from a copy of itself.
Wait "it's still there" { !(Test-Path $exe) -and !(Test-Path $key) }
Start-Sleep 1
$left = @(Get-ChildItem $to | ForEach-Object Name)
if ("$left" -ne "someone's own.txt") { throw "left behind, or gone too: $left" }
Remove-Item -Recurse $to
"$Name $was, updated to $is and removed again, in $to"
