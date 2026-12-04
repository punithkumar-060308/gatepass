@echo off
setlocal
cd /d "%~dp0"

set "PORT=8000"
set "URL=http://localhost:%PORT%"

where python >nul 2>&1
if %errorlevel% equ 0 (
    echo Starting EntryPass dev server at %URL% ...
    start "" "%URL%"
    python -m http.server %PORT%
    goto :eof
)

where py >nul 2>&1
if %errorlevel% equ 0 (
    echo Starting EntryPass dev server at %URL% ...
    start "" "%URL%"
    py -3 -m http.server %PORT%
    goto :eof
)

echo Python was not found in PATH.
echo Install Python or run a static server in this folder on port %PORT%.
pause
exit /b 1
