@echo off
setlocal
cd /d "%~dp0"

if not exist "node_modules\.bin\vite.cmd" (
  echo Dependencies are missing. Run npm install in this project folder first.
  pause
  exit /b 1
)

rem 仓库根用 %~dp0 拼出来，通过 GSHUB_REPO 传给服务端（npm 会曲解自定义 --flag，故不用 --repo）。
set "GSHUB_REPO=%~dp0..\..\.."
npm run dev
set "exit_code=%errorlevel%"
if not "%exit_code%"=="0" (
  echo.
  echo The development server exited with code %exit_code%.
  pause
)
exit /b %exit_code%
