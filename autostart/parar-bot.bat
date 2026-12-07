@echo off
setlocal
echo Encerrando Ofertas Para Voce Bot em segundo plano...
powershell -NoProfile -Command ^
  "$procs = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and ($_.CommandLine -match 'ofertas_para_voce' -and ($_.Name -eq 'cmd.exe' -or $_.Name -eq 'node.exe')) }; " ^
  "if ($procs) { foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue; Write-Host ('Encerrado PID ' + $p.ProcessId + ' (' + $p.Name + ')') } } else { Write-Host 'Nenhuma instancia do bot encontrada em execucao.' }"
echo.
pause
