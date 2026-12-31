@echo off
chcp 65001 > nul
rem このツールを起動する。ダブルクリックで動かす
cd /d "%~dp0"

where node > nul 2>&1
if errorlevel 1 goto nonode
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=4)?0:1)"
if errorlevel 1 goto oldnode

echo このツールを起動します。この画面は、使っているあいだ閉じないでください。
node src\main.js %*
echo.
echo このツールが止まりました。上にエラーが出ていたら、その文をコピーして相談してください。
pause
exit /b 0

:nonode
echo Node.js が見つかりません。docs\setup.md の「1. 入れる」を見て、Node.js を入れてください。
echo https://nodejs.org/ja
pause
exit /b 1

:oldnode
echo Node.js が古いです。22.4 以降を入れてください。いまの版:
node -v
pause
exit /b 1
