@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ==========================================
echo   Талантлар базаси - сайтни янгилаш
echo ==========================================
echo.

rem --- Python ---------------------------------------------------------------
set "PY="
where py >nul 2>nul && set "PY=py -3"
if not defined PY (where python >nul 2>nul && set "PY=python")
if not defined PY (
  echo [!] Python топилмади.
  echo     https://www.python.org/downloads/ дан ўрнатинг
  echo     ва ўрнатишда "Add python.exe to PATH" катагини белгиланг.
  echo.
  pause
  exit /b 1
)

rem --- config.json ---------------------------------------------------------
if not exist "config.json" (
  if exist "config.example.json" (
    copy /y "config.example.json" "config.json" >nul
    echo [i] config.json яратилди. Ҳозир очилади - тўлдириб, сақлаб, файлни ёпинг.
    echo     Керакли майдонлар: site_url, admin_token, q_folder
    echo.
    notepad "config.json"
  ) else (
    echo [!] config.example.json топилмади.
    pause
    exit /b 1
  )
)

rem --- venv ----------------------------------------------------------------
if not exist ".venv\Scripts\python.exe" (
  echo [i] Биринчи ишга тушириш: кутубхоналар ўрнатилмоқда...
  %PY% -m venv .venv
  if errorlevel 1 (
    echo [!] venv яратилмади.
    pause
    exit /b 1
  )
  ".venv\Scripts\python.exe" -m pip install --upgrade pip --quiet
  ".venv\Scripts\python.exe" -m pip install -r requirements.txt --quiet
  if errorlevel 1 (
    echo [!] Кутубхоналарни ўрнатиб бўлмади. Интернетни текширинг.
    pause
    exit /b 1
  )
  echo [i] Тайёр.
  echo.
)

rem --- run -----------------------------------------------------------------
".venv\Scripts\python.exe" update.py %*
set "RC=%ERRORLEVEL%"

echo.
if "%RC%"=="0" (
  echo [OK] Тугалланди. Сайтни очиб, янгиланганини кўринг.
) else (
  echo [!] Хатолик билан тугади ^(код %RC%^).
)
echo.
pause
endlocal
