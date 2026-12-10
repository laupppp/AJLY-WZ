@echo off
rem 安居乐寓采购 · 共享试用服务端（Windows 单机）
rem 监听所有网卡；局域网可直接访问，穿透客户端仍走本机 3012
cd /d "%~dp0.."
set AJLY_HOST=0.0.0.0
set AJLY_PORT=3012
if not defined AJLY_KEEP_DEMO set AJLY_KEEP_DEMO=0
echo 正在启动共享采购服务，保持本窗口开启...
rem 以 SYSTEM 身份清理可能残留的旧进程，避免端口占用导致启动失败
for /f "tokens=5" %%P in ('netstat -ano ^| findstr ":3012" ^| findstr "LISTENING"') do taskkill /F /PID %%P >nul 2>&1
ping -n 2 127.0.0.1 >nul
node server\app.js
pause
