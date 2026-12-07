@echo off
setlocal
cd /d "%~dp0"
python -X utf8 scripts\build_browser.py --serve --open
if errorlevel 1 pause
