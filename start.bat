@echo off
setlocal
cd /d "%~dp0"
where py >nul 2>nul && (set "PY=py -3") || (set "PY=python")
start "TCS-server" /min %PY% -m http.server 8000
timeout /t 2 >nul
start "" http://localhost:8000/index.html
echo 已启动: http://localhost:8000/index.html （关闭 TCS-server 窗口即停止）
