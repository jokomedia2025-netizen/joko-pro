@echo off
chcp 65001 >nul
title Joko Pro
set "ELECTRON_RUN_AS_NODE="
cd /d "%~dp0"
if not exist "node_modules\electron\dist\electron.exe" (
  echo Installing dependencies...
  call npm install
)
start "" "node_modules\electron\dist\electron.exe" .
exit /b 0

