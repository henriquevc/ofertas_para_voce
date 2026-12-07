@echo off
setlocal EnableExtensions

for %%I in ("%~dp0..") do set "APP_DIR=%%~fI"
cd /d "%APP_DIR%"

if not exist "%APP_DIR%\data" mkdir "%APP_DIR%\data"

set "NODE_BIN=node"
where node >nul 2>&1
if errorlevel 1 (
  if exist "C:\Program Files\nodejs\node.exe" (
    set "NODE_BIN=C:\Program Files\nodejs\node.exe"
  )
)

rem Evita abrir duas instancias se o painel na porta 3333 ja estiver respondendo
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 'http://127.0.0.1:3333/api/status'; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
if not errorlevel 1 (
  echo [%date% %time%] Bot ja esta rodando na porta 3333. Encerrando instancia duplicada. >> "%APP_DIR%\data\bot-autostart.log"
  exit /b 0
)

:loop
rem Garante que o build dist\index.js existe
if not exist "%APP_DIR%\dist\index.js" (
  echo [%date% %time%] dist\index.js nao encontrado. Executando npm run build... >> "%APP_DIR%\data\bot-autostart.log"
  call npm run build >> "%APP_DIR%\data\bot-autostart.log" 2>&1
)

rem Limita o tamanho do arquivo de log (rotaciona acima de 5 MB)
if exist "%APP_DIR%\data\bot-autostart.log" (
  for %%F in ("%APP_DIR%\data\bot-autostart.log") do (
    if %%~zF GTR 5242880 (
      move /y "%APP_DIR%\data\bot-autostart.log" "%APP_DIR%\data\bot-autostart.old.log" >nul 2>&1
    )
  )
)

echo [%date% %time%] Iniciando Ofertas Para Voce Bot... >> "%APP_DIR%\data\bot-autostart.log"
"%NODE_BIN%" "%APP_DIR%\dist\index.js" >> "%APP_DIR%\data\bot-autostart.log" 2>&1
echo [%date% %time%] Processo encerrado (codigo %errorlevel%). Reiniciando em 5 segundos... >> "%APP_DIR%\data\bot-autostart.log"
timeout /t 5 /nobreak >nul
goto loop
