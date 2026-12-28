param(
    [ValidateSet('official','testpvp','lowload','all')]
    [string]$Edition = 'all',
    [string]$OutputDir
)
$ErrorActionPreference='Stop'
$taskRoot=Split-Path -Parent $PSScriptRoot

if (!$OutputDir) { $OutputDir = Join-Path $taskRoot 'dist' }

function Get-Sha256([byte[]]$bytes){
    $sha=[Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-','').ToLowerInvariant() }
    finally { $sha.Dispose() }
}

$buildEdText = Get-Content -LiteralPath (Join-Path $taskRoot 'src\AandmAuto\BuildEdition.cs') -Raw -Encoding utf8
$appVersion = if($buildEdText -match 'AppVersion\s*=\s*"([^"]+)"'){$Matches[1]}else{'1.1.1'}
$assemblyVersion = $appVersion + '.0'

function Verify-One([string]$ed){
    $exeName = switch($ed){
        'testpvp' {'冒险与挖矿自动助手-测试服PvP版.exe'}
        'lowload' {'冒险与挖矿自动助手-低负载版.exe'}
        default {'冒险与挖矿自动助手-优化版.exe'}
    }
    $binaryPath = Join-Path $OutputDir $exeName
    if(-not (Test-Path -LiteralPath $binaryPath)){throw ('Missing binary: '+$binaryPath)}
    $bytes=[IO.File]::ReadAllBytes($binaryPath)
    $version=$assemblyVersion
    $flat=([Text.Encoding]::ASCII.GetString($bytes)) -replace ([string][char]0),''
    if(-not $flat.Contains($version)){throw ('Assembly version marker missing in '+$exeName)}
    if($flat.Contains('1.44.0.0')){throw ('Stale 1.44 version marker still present in '+$exeName)}

    $injectPath = Join-Path $OutputDir ('AandmAuto.'+$ed+'.inject.js')
    $backgroundPath = Join-Path $taskRoot 'src\creator_background_guard.js'
    # Load bytes so validation never executes the application and does not lock its output file.
    $assembly=[Reflection.Assembly]::Load($bytes)
    $checks=@{}
    $injectText=''
    foreach($entry in @(
        @('inject',$injectPath,'AandmAuto.inject.js'),
        @('background',$backgroundPath,'AandmAuto.background.js'),
        @('font',(Join-Path $taskRoot 'src\fonts\general.ttf'),'AandmAuto.fonts.general.ttf'),
        @('updateConfig',(Join-Path $taskRoot 'src\update-config.json'),'AandmAuto.update-config.json')
    )){
        $source=[IO.File]::ReadAllBytes($entry[1])
        $stream=$assembly.GetManifestResourceStream($entry[2])
        if($null -eq $stream){throw ('Embedded resource missing ('+$ed+'): '+$entry[2])}
        $memory=New-Object IO.MemoryStream
        try { $stream.CopyTo($memory); $actual=$memory.ToArray() }
        finally { $stream.Dispose(); $memory.Dispose() }
        $expectedHash=Get-Sha256 $source
        $actualHash=Get-Sha256 $actual
        if($actualHash -ne $expectedHash){throw ('Embedded SHA-256 mismatch ('+$ed+'): '+$entry[2])}
        $checks[$entry[0]]=$actualHash
        if($entry[0] -eq 'inject'){$injectText=[Text.Encoding]::UTF8.GetString($actual)}
    }
    foreach($marker in @('creator-3.8.8','__MWA_CREATOR','miningRuntime','daily_step','rune_step','__MWA_APP')){
        if(-not $injectText.Contains($marker)){throw ('Creator resource missing ('+$ed+'): '+$marker)}
    }
    if($ed -eq 'testpvp'){
        if(-not $injectText.Contains('1.1.10-testpvp')){throw 'Creator testpvp version missing'}
        if(-not $injectText.Contains('pvp_deploy_start')){throw 'Creator testpvp tools missing'}
        $stream=$assembly.GetManifestResourceStream('AandmAuto.presets.json')
        if($null -eq $stream){throw 'Missing embedded PvP presets'}
        $memory=New-Object IO.MemoryStream
        try { $stream.CopyTo($memory); $actual=$memory.ToArray() }
        finally { $stream.Dispose(); $memory.Dispose() }
        $checks['presets']=Get-Sha256 $actual
        if($checks['presets'] -ne (Get-Sha256 ([IO.File]::ReadAllBytes((Join-Path $taskRoot 'pvp-simulator\presets.json'))))){throw 'PvP presets SHA-256 mismatch'}
    }elseif($ed -eq 'lowload'){
        foreach($marker in @('1.1.10-lowload','CORE_TICK_INTERVAL_MS = 120','BATTLE_SKIP_INTERVAL_MS = 50','MINING_ACTION_INTERVAL_MS = 800','TASK_STEP_DELAY_SEC = 0.45')){
            if(-not $injectText.Contains($marker)){throw ('Creator low-load marker missing: '+$marker)}
        }
        foreach($marker in @('pvp_deploy_start','BattleV2TalentCatalog')){
            if($injectText.Contains($marker)){throw ('Official-only payload contains PvP marker: '+$marker)}
        }
    }else{
        if(-not $injectText.Contains("C.VERSION = '$appVersion'")){throw 'Creator official version missing'}
        foreach($marker in @('pvp_deploy_start','BattleV2TalentCatalog','var LUA_CORE =')){
            if($injectText.Contains($marker)){throw ('Official payload contains legacy/PvP marker: '+$marker)}
        }
    }
    return @{edition=$ed;exe=$exeName;assemblyVersion=$version;resources=$checks}
}

$targets = if($Edition -eq 'all'){@('official','testpvp')}else{@($Edition)}
$results=@()
foreach($t in $targets){
    $results += Verify-One $t
}
@{result='passed';assemblyVersion=$assemblyVersion;editions=$results} |
    ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $OutputDir 'embedded-test-results.json') -Encoding utf8
Write-Output ('Embedded script, update-config, game font and version match ('+$assemblyVersion+') for: '+($targets -join ', '))
