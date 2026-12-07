# Stop a running mtgai server started with scripts\run.ps1
$procs = Get-CimInstance Win32_Process -Filter "Name = 'java.exe'" | Where-Object { $_.CommandLine -match 'mtgai\.Main' }
if ($procs) {
    $pids = $procs.ProcessId
    Stop-Process -Id $pids -Force
    Write-Host "stopped $($pids -join ', ')"
} else {
    Write-Host "not running"
}
