# Puts an ET-MOTION shortcut on the desktop (no console window, app icon).
$app = Split-Path -Parent $PSScriptRoot
$desk = [Environment]::GetFolderPath('Desktop')
$s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $desk 'ET-MOTION.lnk'))
$s.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
$s.Arguments = '"' + (Join-Path $app 'ET-MOTION.vbs') + '"'
$s.WorkingDirectory = $app
$s.IconLocation = (Join-Path $app 'assets\et-motion.ico') + ',0'
$s.Description = 'ET-MOTION video editor'
$s.Save()
Write-Host "Shortcut made on the desktop."
