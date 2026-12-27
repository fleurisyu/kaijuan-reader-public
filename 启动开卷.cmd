@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>&1 || (echo 未检测到 Node.js，请先打开 https://nodejs.org 下载安装 Node.js 22 或更高版本（选 LTS 版本，一路下一步），装好后重新双击本文件。 && pause && exit /b 1)
if not exist "node_modules\@huggingface\transformers\package.json" (
  echo Installing the local translation engine...
  call npm ci --ignore-scripts --no-audit --no-fund
  if errorlevel 1 echo Translation unavailable. Starting the reader without it.
)
node server.js --open
pause
