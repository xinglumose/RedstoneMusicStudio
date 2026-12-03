@echo off
chcp 65001 >nul
title Redstone Music Studio
where python >nul 2>nul
if %errorlevel%==0 (
    python "%~dp0server.py"
) else (
    echo Python not found. Opening standalone web studio directly...
    start "" "%~dp0web\index.html"
)
