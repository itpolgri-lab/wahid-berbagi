@echo off
cd /d "%~dp0"
title Wahid-Berbagi ^& Remote PC Hub
color 0B
cls
echo ========================================================
echo   WAHID-BERBAGI ^& MULTI-PC REMOTE DESKTOP SERVER
echo ========================================================
echo.
echo [1/3] Memeriksa instalasi Node.js...
where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Node.js belum terinstall di sistem ini!
    echo Silakan install Node.js dari https://nodejs.org/
    echo.
    pause
    exit /b
)

if not exist node_modules (
    echo [2/3] Memasang paket dependensi...
    call npm install
)

echo [3/3] Menyiapkan Remote Client Agent (WahidAgent.exe)...
if exist C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe (
    C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /target:exe /optimize+ /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /out:WahidAgent.exe WahidAgent.cs >nul 2>&1
)

echo.
echo ========================================================
echo   SERVER SEDANG BERJALAN...
echo   Membuka browser otomatis...
echo ========================================================
echo.

start http://localhost:7040
node server.js

echo.
echo Server telah berhenti.
pause
