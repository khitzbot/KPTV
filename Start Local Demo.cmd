@echo off
setlocal
cd /d "%~dp0"
if not exist "browser-prototype\node_modules\hls.js\dist\hls.min.js" (
  call npm.cmd --prefix browser-prototype ci --ignore-scripts --no-audit --no-fund
  if errorlevel 1 (
    echo Check Node.js 24, npm and the network connection for first-time setup.
    pause
    exit /b 1
  )
)
node local-demo\server.mjs
if errorlevel 1 (
  echo Check that Node.js 24 is installed and that ports 8794 and 8795 are free.
  pause
)
