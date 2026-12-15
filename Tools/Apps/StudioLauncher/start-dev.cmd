@echo off
setlocal
cd /d "%~dp0"

if not exist "node_modules\.bin\vite.cmd" (
  echo Dependencies are missing. Run npm install in this project folder first.
  pause
  exit /b 1
)

npm run dev

set "exit_code=%errorlevel%"
if not "%exit_code%"=="0" (
  echo.
  echo The development server exited with code %exit_code%.
  pause
)
exit /b %exit_code%
