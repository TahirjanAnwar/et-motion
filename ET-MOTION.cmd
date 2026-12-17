@echo off
rem Starts ET-MOTION. After an update the app exits with code 3 and starts again here.
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is missing. Double-click setup.cmd first.
  pause
  exit /b 1
)
if not exist node_modules call npm install --omit=dev --no-audit --no-fund
set ET_MOTION_REUSE_WINDOW=
:run
node server\main.js %*
if %errorlevel%==3 (
  set ET_MOTION_REUSE_WINDOW=1
  goto run
)
endlocal
