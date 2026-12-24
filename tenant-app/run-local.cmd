@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 26 required. & pause & exit /b 1)
if not exist node_modules\express\package.json (
  call npm ci --ignore-scripts --no-audit --no-fund
  if errorlevel 1 (pause & exit /b 1)
)
echo Local address http://127.0.0.1:3867/
call npm start
pause
