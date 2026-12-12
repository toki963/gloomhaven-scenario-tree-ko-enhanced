@echo off
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (
  start "Gloomhaven local server" /min py -3 -m http.server 8000 --bind 127.0.0.1
  goto :open
)
where python >nul 2>nul
if %errorlevel%==0 (
  start "Gloomhaven local server" /min python -m http.server 8000 --bind 127.0.0.1
  goto :open
)
echo Python was not found. Open index.html directly in your browser instead.
pause
goto :eof
:open
timeout /t 2 /nobreak >nul
start "" http://127.0.0.1:8000

