@echo off
chcp 65001 >nul
title LAN Transfer - 局域网文件互传
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 没有检测到 Node.js，请先安装 Node.js 18 或更高版本：https://nodejs.org/
  pause
  exit /b 1
)
echo 正在启动局域网文件互传服务...
node server.js
pause
