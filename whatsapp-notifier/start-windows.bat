@echo off
REM Double-click to start. Keeps the notifier running and restarts it if it stops.
cd /d "%~dp0"
if not exist node_modules (
  set PUPPETEER_SKIP_DOWNLOAD=1
  call npm install --no-audit --no-fund
)
:loop
node notifier.js
echo Notifier stopped. Restarting in 10 seconds... (close this window to stop)
timeout /t 10 /nobreak >nul
goto loop
