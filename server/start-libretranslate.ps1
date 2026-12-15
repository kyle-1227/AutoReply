param(
    [ValidateRange(1, 65535)][int]$Port,
    [ValidatePattern('^(en|zh|ms|id|th|vi|tl|zt)(,(en|zh|ms|id|th|vi|tl|zt))*$')][string]$Languages,
    [switch]$Prepare,
    [switch]$Stop,
    [string]$InstallRoot
)

$ErrorActionPreference = 'Stop'
$root = if ($Stop -and $InstallRoot) { $InstallRoot } else { Split-Path -Parent $PSScriptRoot }
$python = Join-Path $root 'runtime\libretranslate\python.exe'
$entry = Join-Path $root 'server\libre-service.py'
$config = Join-Path $root 'config'
$location = Join-Path $config 'libretranslate-data'
$pidFile = Join-Path $location 'libretranslate.pid'
$stdout = Join-Path $location 'libretranslate.log'
$stderr = Join-Path $location 'libretranslate-error.log'

if ($Stop) {
    if (-not (Test-Path -LiteralPath $pidFile -PathType Leaf)) { return }
    $ownedId = 0
    if (-not [int]::TryParse([string](Get-Content -LiteralPath $pidFile -Raw), [ref]$ownedId) -or $ownedId -le 0) { return }
    $process = Get-Process -Id $ownedId -ErrorAction SilentlyContinue
    if (!$process -or $process.ProcessName -ne 'python') { return }
    try {
        # Keep this process handle open across the ownership check and the wait.
        # A terminated process can still be returned by Get-Process until all handles close.
        $null = $process.Handle
        $worker = Get-CimInstance Win32_Process -Filter "ProcessId=$ownedId"
        if (!$worker -or $worker.ExecutablePath -ne $python -or !$worker.CommandLine -or
            $worker.CommandLine.IndexOf('"' + $entry + '"', [StringComparison]::OrdinalIgnoreCase) -lt 0) { return }
        if (!$process.HasExited) { $process.Kill() }
        if (!$process.WaitForExit(10000)) { throw 'Could not stop the installed LibreTranslate service.' }
    } catch [System.InvalidOperationException] {
        if (!$process.HasExited) { throw }
    } finally {
        $process.Dispose()
    }
    return
}

if (-not (Test-Path -LiteralPath $python -PathType Leaf)) { throw 'Reinstall the AutoReply package with bundled LibreTranslate.' }
if (-not $Languages) {
    $selection = Join-Path $config 'libretranslate-languages.txt'
    $savedLanguages = if (Test-Path -LiteralPath $selection -PathType Leaf) {
        ([string](Get-Content -LiteralPath $selection -Raw)).Trim()
    }
    $Languages = if ($savedLanguages) { $savedLanguages } else { 'en,zh,ms' }
}
if ($Languages -notmatch '^(en|zh|ms|id|th|vi|tl|zt)(,(en|zh|ms|id|th|vi|tl|zt))*$') { throw 'Invalid language selection.' }
if (-not $Port) {
    $settings = Join-Path $config 'libretranslate.json'
    $Port = if (Test-Path -LiteralPath $settings -PathType Leaf) { (Get-Content -LiteralPath $settings -Raw | ConvertFrom-Json).port } else { 5000 }
    if ($Port -lt 1 -or $Port -gt 65535) { throw 'Invalid LibreTranslate port.' }
}

New-Item -ItemType Directory -Path $location -Force | Out-Null
if ($Prepare) {
    & $python -I -B -u $entry --data $location --languages $Languages --prepare
    if ($LASTEXITCODE -ne 0) { throw 'Could not prepare the selected language models.' }
    return
}

$baseUrl = "http://127.0.0.1:$Port"
$required = @('en','zh') + $Languages.Split(',')
function Test-TranslationService {
    try {
        $available = Invoke-RestMethod -Uri "$baseUrl/languages" -TimeoutSec 2
        $codes = foreach ($language in $available) {
            switch ($language.code) { 'zh-Hans' { 'zh' }; 'zh-Hant' { 'zt' }; default { $language.code } }
        }
        return (@($required | Where-Object { $_ -notin $codes }).Count -eq 0)
    } catch { return $false }
}

if (Test-TranslationService) {
    Write-Output "LibreTranslate is ready at $baseUrl"
    return
}
if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
    throw "Port $Port is in use. Enter a free port in AutoReply and start LibreTranslate again."
}

$arguments = @('-I', '-B', '-u', ('"' + $entry + '"'), '--data', ('"' + $location + '"'), '--languages', $Languages, '--port', "$Port")
$launch = @{
    FilePath = $python
    ArgumentList = $arguments
    WorkingDirectory = $location
    PassThru = $true
    WindowStyle = 'Hidden'
    RedirectStandardOutput = $stdout
    RedirectStandardError = $stderr
}
$process = Start-Process @launch
Set-Content -LiteralPath $pidFile -Value $process.Id -Encoding ASCII
Write-Output "Starting LibreTranslate at $baseUrl"
$until = (Get-Date).AddMinutes(12)
while ((Get-Date) -lt $until) {
    if (Test-TranslationService) {
        Write-Output "LibreTranslate is ready at $baseUrl"
        return
    }
    if ($process.HasExited) { throw "LibreTranslate stopped. Check $stdout and $stderr." }
    Start-Sleep -Seconds 2
}
throw "LibreTranslate is still preparing its language models. Check $stdout and $stderr."
