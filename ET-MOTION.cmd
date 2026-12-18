@echo off
rem Starts ET-MOTION. After an update the app exits with code 3 and starts again here.
rem An installed copy has its own Node.js in runtime\; a git copy uses the one on the PC.
setlocal
cd /d "%~dp0"
set "NODE=%~dp0runtime\node.exe"
if exist "%NODE%" goto start
set "NODE=node"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is missing. Double-click setup.cmd first.
  pause
  exit /b 1
)
if not exist node_modules call npm install --omit=dev --no-audit --no-fund
:start
set ET_MOTION_REUSE_WINDOW=
:run
"%NODE%" server\main.js %*
if %errorlevel%==3 (
  set ET_MOTION_REUSE_WINDOW=1
  goto run
)
endlocal
