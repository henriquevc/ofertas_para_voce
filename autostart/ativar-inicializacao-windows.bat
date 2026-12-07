@echo off
setlocal
set "VBS_PATH=%~dp0iniciar-oculto.vbs"
set "STARTUP_DIR=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "LNK_PATH=%STARTUP_DIR%\OfertasParaVoceBot.lnk"

powershell -NoProfile -Command ^
  "$ws = New-Object -ComObject WScript.Shell; " ^
  "$s = $ws.CreateShortcut('%LNK_PATH%'); " ^
  "$s.TargetPath = 'wscript.exe'; " ^
  "$s.Arguments = '\"%VBS_PATH%\"'; " ^
  "$s.WorkingDirectory = '%~dp0..'; " ^
  "$s.Description = 'Inicia automaticamente o bot Ofertas Para Voce ao ligar o Windows'; " ^
  "$s.Save(); " ^
  "Write-Host 'Inicializacao automatica ATIVADA com sucesso!'; " ^
  "Write-Host 'Atalho criado em: %LNK_PATH%'"

echo.
pause
