@echo off
setlocal
cd /d "%~dp0"
node stalker-manager\server.mjs
if errorlevel 1 (
  echo Check that Node.js 22+ is installed and that ports 8796, 8797 and 8798 are free.
  pause
)
