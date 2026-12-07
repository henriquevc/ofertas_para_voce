@echo off
setlocal
set "LNK_PATH=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\OfertasParaVoceBot.lnk"

if exist "%LNK_PATH%" (
  del /f /q "%LNK_PATH%"
  echo Inicializacao automatica DESATIVADA com sucesso!
) else (
  echo O atalho de inicializacao automatica nao estava instalado.
)

echo.
pause
