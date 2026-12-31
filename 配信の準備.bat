@echo off
rem Start this tool, then let it start VOICEVOX, the avatar app and Streamlabs in order.
rem Keep this file ASCII only with CRLF line endings.
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 goto nonode
node src\main.js --prepare
echo.
echo This tool has stopped. If there is an error above, please copy it.
pause
exit /b 0

:nonode
echo Node.js was not found. Please install the LTS version from https://nodejs.org/ja
pause
exit /b 1
