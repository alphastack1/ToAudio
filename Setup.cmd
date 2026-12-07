@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" python -m venv .venv
if errorlevel 1 goto fail
".venv\Scripts\python.exe" -m pip install -e ".[mirror,quantize]"
if errorlevel 1 goto fail
".venv\Scripts\python.exe" scripts\models.py restore
if errorlevel 1 goto fail
if not exist "runtime\llama-server.exe" ".venv\Scripts\python.exe" scripts\models.py runtime cpu
if errorlevel 1 goto fail
echo Setup complete. Open Launch.cmd.
exit /b 0
:fail
echo Setup could not finish. See the preceding message.
pause
exit /b 1
