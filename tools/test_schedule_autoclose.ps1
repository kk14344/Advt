$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$exe = Get-ChildItem -LiteralPath (Join-Path $root 'dist') -Filter '*.exe' | Select-Object -First 1
Add-Type -AssemblyName System.Web.Extensions
$serializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$assembly = [Reflection.Assembly]::LoadFile($exe.FullName)
$bookType = $assembly.GetType('AandmAuto.ScheduleBook', $true)

# 1. Verify fresh ScheduleBook defaults are ALL off (opt-in)
$fresh = [Activator]::CreateInstance($bookType)
if ($fresh.Version -ne 3) { throw ('Expected Version 3, got ' + $fresh.Version) }
if ($fresh.LaunchWhenClosed -or $fresh.AutoCheckin -or $fresh.MineFollowup -or $fresh.EscortFollowup -or $fresh.RefineFollowup) {
    throw 'Fresh ScheduleBook must have all background auto-start switches disabled by default'
}

# 2. Verify HasDueFile returns false when schedule file does not exist
$missingDir = Join-Path $root ('dist\missing-sched-' + [guid]::NewGuid().ToString('N'))
$hasDue = $bookType.GetMethod('HasDueFile', [Reflection.BindingFlags]'Static,NonPublic').Invoke($null, [object[]]@([string]$missingDir, [datetime]::Now))
if ($hasDue) { throw 'HasDueFile should return false when schedule file is missing' }

# 3. Verify ExtractTaskCommand parses escaped paths
$extract = $bookType.GetMethod('ExtractTaskCommand', [Reflection.BindingFlags]'Static,NonPublic')
$cmd = $extract.Invoke($null, [object[]]@([string]'<Task><Actions><Exec><Command>&quot;C:\A &amp; B\helper.exe&quot;</Command></Exec></Actions></Task>'))
if ($cmd -ne 'C:\A & B\helper.exe') { throw ('Unexpected command extracted: ' + $cmd) }

# 4. End-to-end test: --scheduled-run executing a daily plan must auto-close after finishing
$data1 = Join-Path $root ('dist\autoclose-fixture-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $data1 | Out-Null
$proc1 = $null
try {
    $now = [datetime]::Now
    $due = $now.AddMinutes(-1)
    $fixture = @{
        Version = 3
        LaunchWhenClosed = $true
        Plans = @(@{
            Id = 'plan-daily-1'
            Name = '每日计划'
            Enabled = $true
            Kind = 'daily'
            Times = $due.ToString('HH:mm')
            Dates = ''
            Weekdays = 127
            IntervalMinutes = 60
            Anchor = $due.AddMinutes(-5).ToString('s')
            StartDate = ''
            EndDate = ''
            WindowStart = '00:00'
            WindowEnd = '23:59'
            MaxWaitMinutes = 30
            Cursor = $due.AddMinutes(-2).ToString('s')
            Steps = @(@{ Task = 'daily'; Minutes = 0 })
        })
        Pending = @()
        MineFollowup = $false
        EscortFollowup = $false
        RefineFollowup = $false
        Harvest = @()
        AutoCheckin = $false
        LastCheckinSlot = 0
    }
    [IO.File]::WriteAllText((Join-Path $data1 'task-schedules-v2.json'), $serializer.Serialize($fixture), (New-Object Text.UTF8Encoding($false)))
    $start1 = New-Object Diagnostics.ProcessStartInfo
    $start1.FileName = $exe.FullName
    $start1.Arguments = '--no-schtasks --scheduled-run --data-root "' + $data1 + '"'
    $start1.UseShellExecute = $false
    $start1.EnvironmentVariables['AANDM_SMOKE'] = '1'
    $start1.EnvironmentVariables['AANDM_SCHEDULE_AUTOCLOSE_SMOKE'] = '1'
    $proc1 = [Diagnostics.Process]::Start($start1)
    if (-not $proc1.WaitForExit(30000)) { throw 'Scheduled daily plan process did not auto-close within 30s' }
    $rep1 = Get-Content -LiteralPath (Join-Path $data1 'schedule-autoclose-smoke.json') -Raw -Encoding utf8 | ConvertFrom-Json
    if ($rep1.result -ne 'passed') { throw ('Autoclose smoke failed: ' + ($rep1 | ConvertTo-Json -Depth 5)) }
} finally {
    if ($proc1 -and -not $proc1.HasExited) { $proc1.Kill() }
    if ($proc1) { $proc1.Dispose() }
    for ($i = 0; $i -lt 15 -and (Test-Path -LiteralPath $data1); $i++) {
        Remove-Item -LiteralPath $data1 -Recurse -Force -ErrorAction SilentlyContinue
        if (Test-Path -LiteralPath $data1) { Start-Sleep -Milliseconds 200 }
    }
}

# 5. End-to-end test: v2 -> v3 upgrade automatically disables silent default-on followups & deletes stale XML
$data2 = Join-Path $root ('dist\migrate-v3-fixture-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $data2 | Out-Null
$proc2 = $null
try {
    $v2Fixture = '{"Version":2,"LaunchWhenClosed":false,"Plans":[],"Pending":[],"MineFollowup":true,"EscortFollowup":true,"RefineFollowup":true,"Harvest":[{"Task":"refine","Account":"TEST","DueUtc":"2030-01-01T00:00:00Z"}],"AutoCheckin":false,"LastCheckinSlot":0}'
    [IO.File]::WriteAllText((Join-Path $data2 'task-schedules-v2.json'), $v2Fixture, (New-Object Text.UTF8Encoding($false)))
    [IO.File]::WriteAllText((Join-Path $data2 'windows-harvest-task.xml'), '<Task/>', [Text.Encoding]::Unicode)
    $start2 = New-Object Diagnostics.ProcessStartInfo
    $start2.FileName = $exe.FullName
    $start2.Arguments = '--no-schtasks --data-root "' + $data2 + '"'
    $start2.UseShellExecute = $false
    $start2.EnvironmentVariables['AANDM_SMOKE'] = '1'
    $start2.EnvironmentVariables['AANDM_SCHEDULE_AUTOCLOSE_SMOKE'] = '1'
    $proc2 = [Diagnostics.Process]::Start($start2)
    if (-not $proc2.WaitForExit(30000)) { throw 'Migration smoke did not exit within 30s' }
    $rep2 = Get-Content -LiteralPath (Join-Path $data2 'schedule-autoclose-smoke.json') -Raw -Encoding utf8 | ConvertFrom-Json
    if ($rep2.result -ne 'passed') { throw ('Migration smoke failed: ' + ($rep2 | ConvertTo-Json -Depth 5)) }
} finally {
    if ($proc2 -and -not $proc2.HasExited) { $proc2.Kill() }
    if ($proc2) { $proc2.Dispose() }
    for ($i = 0; $i -lt 15 -and (Test-Path -LiteralPath $data2); $i++) {
        Remove-Item -LiteralPath $data2 -Recurse -Force -ErrorAction SilentlyContinue
        if (Test-Path -LiteralPath $data2) { Start-Sleep -Milliseconds 200 }
    }
}

Write-Output 'Passed all schedule opt-in, v3 migration cleanup, and --scheduled-run auto-close checks.'
