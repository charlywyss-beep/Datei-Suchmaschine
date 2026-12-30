$ErrorActionPreference = 'Stop'

$src = Join-Path $PSScriptRoot 'Datei-Suchmaschine-Pro.exe'
$deskDir = 'C:\Users\01\Desktop'
$dst = Join-Path $deskDir 'Datei-Suchmaschine-Pro.exe'

if (-not (Test-Path $src)) {
    Write-Error "Build nicht gefunden: $src"
    exit 1
}

Stop-Process -Name 'Datei-Suchmaschine-Pro' -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 1500

Copy-Item -Force -Path $src -Destination $dst
$fi = Get-Item $dst
Write-Output ("Aktualisiert: {0} ({1:N0} Bytes, {2})" -f $fi.FullName, $fi.Length, $fi.LastWriteTime)

Start-Process -FilePath $dst -WorkingDirectory $deskDir -Wait
