@echo off
setlocal
cd /d "%~dp0browser-prototype"
if not exist "node_modules\hls.js\dist\hls.min.js" (
  call npm.cmd ci --ignore-scripts --no-audit --no-fund
  if errorlevel 1 goto failed
)
call npm.cmd start
if errorlevel 1 goto failed
exit /b 0

:failed
echo Check that Node.js 24 and npm are installed and Relay is not already running.
pause
exit /b 1
