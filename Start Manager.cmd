@echo off
setlocal
cd /d "%~dp0"
if not exist "browser-prototype\node_modules\hls.js\dist\hls.min.js" (
  call npm.cmd --prefix browser-prototype ci --ignore-scripts --no-audit --no-fund
  if errorlevel 1 (
    echo Note: Could not install hls.js automatically. The manager will still start, and Safari plays HLS natively.
  )
)
node stalker-manager\server.mjs
if errorlevel 1 (
  echo Check that Node.js 22+ is installed and that port 8798 is free.
  pause
)
