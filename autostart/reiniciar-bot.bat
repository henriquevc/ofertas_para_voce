@echo off
setlocal EnableExtensions

echo Encerrando instancia atual do Ofertas Para Voce Bot...
powershell -NoProfile -Command ^
  "$parentPid = (Get-CimInstance Win32_Process -Filter ('ProcessId=' + $PID)).ParentProcessId; " ^
  "$procs = Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $parentPid -and $_.CommandLine -and ($_.CommandLine -match 'ofertas_para_voce') -and ($_.CommandLine -notmatch 'reiniciar-bot\.bat') -and ($_.Name -eq 'cmd.exe' -or $_.Name -eq 'node.exe') }; " ^
  "if ($procs) { foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue; Write-Host ('Encerrado PID ' + $p.ProcessId + ' (' + $p.Name + ')') } } else { Write-Host 'Nenhuma instancia anterior encontrada em execucao.' }"

timeout /t 2 /nobreak >nul

echo.
echo Iniciando Ofertas Para Voce Bot em segundo plano...
wscript.exe "%~dp0iniciar-oculto.vbs"

echo Aguardando servidor responder em http://127.0.0.1:3333 ...
powershell -NoProfile -Command ^
  "$ok = $false; for ($i = 0; $i -lt 15; $i++) { Start-Sleep -Seconds 1; try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 'http://127.0.0.1:3333/api/status'; if ($r.StatusCode -eq 200) { $ok = $true; break } } catch {} }; " ^
  "if ($ok) { Write-Host 'Servidor reiniciado com sucesso!' -ForegroundColor Green } else { Write-Host 'Servidor ainda inicializando. Verifique data\bot-autostart.log se demorar.' -ForegroundColor Yellow }"

echo.
pause
