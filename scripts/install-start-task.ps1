# Installs (or removes) the "Teddy Office morning start" scheduled task: on working days at 08:30 (or as soon as the
# PC is on after that), and every quarter of an hour after that until the end of the working day, scripts/start-office.py
# opens the office if it isn't running, minimised, with no window brought to the front. It also runs when you sign in
# or unlock the PC, because a PC asleep at 08:30 (Modern Standby) freezes the 08:30 run until Windows ends it. It opens
# the office only on working days from 08:30 until the end of the working day, and not on a day you closed it yourself;
# an office that stopped without being closed comes back. It runs as you, only while you're logged on, with pythonw (no
# console window).
#
#   powershell -ExecutionPolicy Bypass -File scripts\install-start-task.ps1                 # install or update
#   powershell -ExecutionPolicy Bypass -File scripts\install-start-task.ps1 -Time 08:15     # another time
#   powershell -ExecutionPolicy Bypass -File scripts\install-start-task.ps1 -Remove         # take it away
param(
    [string]$Workspace = (Join-Path $PSScriptRoot '..\sample-workspace'),
    [string]$Time = '08:30',
    [string]$Until = '17:00',
    [switch]$Remove
)
$ErrorActionPreference = 'Stop'
$name = 'Teddy Office morning start'

if ($Remove) {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false
    Write-Output "Removed the scheduled task '$name'."
    return
}

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$ws = (Resolve-Path $Workspace).Path
$script = Join-Path $repo 'scripts\start-office.py'
# pythonw.exe beside the Python that 'py -3' runs: no console window.
$python = (& py -3 -c "import sys; print(sys.executable)").Trim()
$pythonw = Join-Path (Split-Path $python) 'pythonw.exe'
if (-not (Test-Path $pythonw)) { throw "pythonw.exe wasn't found beside $python." }

$action = New-ScheduledTaskAction -Execute $pythonw -Argument ('"{0}" --workspace "{1}" --extension "{2}" --from {3} --until {4}' -f $script, $ws, $repo, $Time, $Until) -WorkingDirectory $repo
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$morning = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday, Tuesday, Wednesday, Thursday, Friday -At $Time
# Local time with no UTC offset, so it stays at 08:30 when the clocks change (with an offset it would move an hour).
$morning.StartBoundary = [datetime]::Today.Add([TimeSpan]::Parse($Time)).ToString("yyyy-MM-dd'T'HH:mm:ss")
# Then every quarter of an hour until the end of the working day, so an office that stopped comes back.
$day = [TimeSpan]::Parse($Until) - [TimeSpan]::Parse($Time)
$morning.Repetition = (New-ScheduledTaskTrigger -Once -At $Time -RepetitionInterval (New-TimeSpan -Minutes 15) -RepetitionDuration $day).Repetition
$signIn = New-ScheduledTaskTrigger -AtLogOn -User $me
$unlockClass = Get-CimClass -Namespace Root/Microsoft/Windows/TaskScheduler -ClassName MSFT_TaskSessionStateChangeTrigger
$unlock = New-CimInstance -CimClass $unlockClass -ClientOnly
$unlock.StateChange = 8  # TASK_SESSION_UNLOCK
$unlock.UserId = $me
$unlock.Enabled = $true
# Queue, not IgnoreNew: an unlock while a frozen 08:30 run is still waiting to be ended must not be dropped.
# Priority 4 (normal): at the scheduler's default (7, below normal) Python barely ran on a busy laptop (CPU at 90%+).
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 15) -MultipleInstances Queue -Priority 4
$principal = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited
$description = 'Opens Teddy Office (minimised, nothing brought to the front) on working days if it is not running: at the morning start time, every quarter of an hour until the end of the working day, and when you sign in or unlock. Leaves it closed on a day you closed it yourself. See docs/sop/teddy-office.md.'
Register-ScheduledTask -TaskName $name -Action $action -Trigger $morning, $signIn, $unlock -Settings $settings -Principal $principal -Description $description -Force | Out-Null
$task = Get-ScheduledTask -TaskName $name
$info = Get-ScheduledTaskInfo -TaskName $name
Write-Output ("Installed '{0}': {1}; next run {2}; runs {3} {4}" -f $name, $task.State, $info.NextRunTime, $pythonw, $action.Arguments)
