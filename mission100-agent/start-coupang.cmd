@echo off
REM Runs the Worker on this PC so Coupang sees the IP registered in WING.
REM Keep this window open while using Orders / price changes. Close it to stop.
cd /d "%~dp0worker"
set "PATH=C:\Program Files\nodejs;%PATH%"
echo Coupang PC Worker: http://localhost:8787  (Ctrl+C to stop)
npx wrangler dev --port 8787 --ip 127.0.0.1
pause
