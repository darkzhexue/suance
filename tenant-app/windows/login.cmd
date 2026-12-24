@echo off
setlocal
cd /d "%~dp0"
pythonw.exe -I -X utf8 "%~dp0login.py"
if errorlevel 1 pause
