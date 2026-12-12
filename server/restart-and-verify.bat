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
echo   --- 3) Probe whether NEW code (confirmReceipt) is loaded ---
node --no-warnings -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('D:/ajly-shared-data/shared.sqlite',{readOnly:true});const row=db.prepare(\"SELECT token FROM sessions WHERE account='LiuPeng' AND revoked=0 AND expiresAt>? ORDER BY createdAt DESC LIMIT 1\").get(new Date().toISOString());if(!row){console.log('PROBE=NO_TOKEN');process.exit(0)}(async()=>{try{const r=await fetch('http://127.0.0.1:3012/api/action',{method:'POST',headers:{Authorization:'Bearer '+row.token,'Content-Type':'application/json'},body:JSON.stringify({calls:[{name:'confirmReceipt',args:[{orderId:'PROBE-NO-SUCH-ORDER'}]}]})});const d=await r.json();const stale=d.error&&d.error.indexOf('未知动作')>=0;console.log('PROBE='+(stale?'STALE_OLD_CODE':'NEW_CODE_LOADED')+' | '+JSON.stringify(d.error||d.state&&d.state.revision||''))}catch(e){console.log('PROBE=ERROR '+e.message)}})()"

echo.
echo Writing result summary to .workbuddy\restart-result.txt ...
if not exist ".workbuddy" mkdir ".workbuddy"
echo RESTART_TIME=%date% %time% > ".workbuddy\restart-result.txt"
echo LISTEN_3012: >> ".workbuddy\restart-result.txt"
netstat -ano | findstr ":3012" | findstr "LISTENING" >> ".workbuddy\restart-result.txt"
echo HEALTH: >> ".workbuddy\restart-result.txt"
curl -s -m 3 http://127.0.0.1:3012/api/health >> ".workbuddy\restart-result.txt"
echo. >> ".workbuddy\restart-result.txt"
echo NEW_CODE_PROBE: >> ".workbuddy\restart-result.txt"
node --no-warnings -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('D:/ajly-shared-data/shared.sqlite',{readOnly:true});const row=db.prepare(\"SELECT token FROM sessions WHERE account='LiuPeng' AND revoked=0 AND expiresAt>? ORDER BY createdAt DESC LIMIT 1\").get(new Date().toISOString());if(!row){console.log('NO_TOKEN');process.exit(0)}(async()=>{try{const r=await fetch('http://127.0.0.1:3012/api/action',{method:'POST',headers:{Authorization:'Bearer '+row.token,'Content-Type':'application/json'},body:JSON.stringify({calls:[{name:'confirmReceipt',args:[{orderId:'PROBE-NO-SUCH-ORDER'}]}]})});const d=await r.json();const stale=d.error&&d.error.indexOf('未知动作')>=0;console.log(stale?'STALE_OLD_CODE':'NEW_CODE_LOADED')}catch(e){console.log('ERROR '+e.message)}})()" >> ".workbuddy\restart-result.txt" 2>&1
type ".workbuddy\restart-result.txt"

echo.
echo ============================================================
echo  Done. Please check the results above.
echo ============================================================
pause
