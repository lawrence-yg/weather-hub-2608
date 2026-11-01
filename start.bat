@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "NODE=node"
where node >nul 2>nul || set "NODE=C:\Program Files\nodejs\node.exe"
%NODE% server.js
if errorlevel 1 (
  echo.
  echo Server already running or failed to start. Opening page...
  start "" http://127.0.0.1:8787
)
