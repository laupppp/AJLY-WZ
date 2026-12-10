@echo off
chcp 65001 >nul
title AJLY Purchase - Restart and Verify
echo.
echo ============================================================
echo  AJLY Purchase Service - Restart and API Verification
echo ============================================================
echo.
echo Requesting administrator privileges...

net session >nul 2>&1
if %errorlevel% neq 0 (
  echo [!] Not running as administrator. Requesting elevation...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)

echo [OK] Administrator privileges confirmed.
echo.

echo [1/4] Stopping old service process on port 3012...
for /f "tokens=5" %%P in ('netstat -ano ^| findstr ":3012" ^| findstr "LISTENING"') do (
  echo     Killing PID %%P
  taskkill /F /PID %%P >nul 2>&1
)
ping -n 3 127.0.0.1 >nul

echo [2/4] Restarting scheduled task...
schtasks /end /tn "AJLY 共享采购服务" >nul 2>&1
schtasks /run /tn "AJLY 共享采购服务" >nul 2>&1
ping -n 8 127.0.0.1 >nul

echo [3/4] Checking port 3012...
netstat -ano | findstr ":3012" | findstr "LISTENING"
if errorlevel 1 (
  echo [!] Service did not start. Trying direct launch...
  cd /d "D:\AJLY-WZ"
  start "AJLY Service" cmd /c "node server\app.js"
  ping -n 5 127.0.0.1 >nul
)

echo [4/4] Running API verification (serial, avoid SQLite lock)...
cd /d "D:\AJLY-WZ"
echo.
echo   --- 1) Interface smoke test ---
node --no-warnings tests/real-api-smoke.js
echo.
echo   --- 2) Revenue order real API chain ---
node --no-warnings tests/revenue-real-api.js

echo.
echo ============================================================
echo  Done. Please check the results above.
echo ============================================================
pause
