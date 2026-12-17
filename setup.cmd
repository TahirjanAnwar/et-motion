@echo off
rem One-time setup: Node.js, FFmpeg, the app's packages and a desktop shortcut.
setlocal
cd /d "%~dp0"
echo === ET-MOTION setup ===

where node >nul 2>nul
if errorlevel 1 (
  echo Installing Node.js ...
  winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  set "PATH=%PATH%;%ProgramFiles%\nodejs"
)

where ffmpeg >nul 2>nul
if errorlevel 1 (
  if not exist "%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg*" (
    echo Installing FFmpeg ...
    winget install -e --id Gyan.FFmpeg --accept-source-agreements --accept-package-agreements
  )
)

echo Installing the app's packages ...
call npm install --omit=dev --no-audit --no-fund
if errorlevel 1 (
  echo npm install failed. Close this window, open it again and retry.
  pause
  exit /b 1
)

echo Making the desktop shortcut ...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\make-shortcut.ps1"

echo.
echo Done. Start ET-MOTION from the desktop shortcut.
pause
