@echo off
setlocal
cd /d "%~dp0"
set "FOLIO_PY=python"
if exist ".venv\Scripts\python.exe" set "FOLIO_PY=.venv\Scripts\python.exe"
"%FOLIO_PY%" -X utf8 run.py serve --open
if errorlevel 1 pause
