@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
set "PORT=4188"
set "WORKSPACE_DATA_DIR="
echo 服务启动后访问 http://127.0.0.1:4188/
echo 保留窗口，按 Ctrl+C 停止。
if not defined YL_NO_BROWSER start "" /b powershell.exe -NoProfile -NonInteractive -Command "$u='http://127.0.0.1:4188/'; for($i=0;$i -lt 12;$i++){try{ $r=Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri $u; if($r.StatusCode -eq 200){Start-Process $u; break} }catch{}; Start-Sleep -Milliseconds 500}"
node server.mjs
if errorlevel 1 goto fail
exit /b 0
:fail
echo 启动失败，请检查运行环境和端口 4188。详见本项目的「启动说明.md」。
if not defined YL_NO_BROWSER pause
exit /b 1
