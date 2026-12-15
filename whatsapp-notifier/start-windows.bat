@echo off
REM Double-click to start. A setup page opens in your browser.
REM Keeps running and restarts by itself if it stops. Close this window to stop.
cd /d "%~dp0"
echo Starting Kedarling WhatsApp messages... (first time takes a minute)
set PUPPETEER_SKIP_DOWNLOAD=1
call npm install --no-audit --no-fund --silent >nul 2>&1
set OPEN=
:loop
node notifier.js %OPEN%
set OPEN=--no-open
echo Stopped. Restarting in 5 seconds... (close this window to stop)
timeout /t 5 /nobreak >nul
goto loop
