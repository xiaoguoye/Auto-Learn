@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Install Node.js 20 or newer, then run this file again.
  pause
  exit /b 1
)
start "Learning Panel" /min cmd /c "node src\server.js"
timeout /t 1 /nobreak >nul
start "" "http://127.0.0.1:9097"
endlocal
