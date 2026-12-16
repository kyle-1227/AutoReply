param(
    [string]$NsisCompiler = $env:NSIS_EXE,
    [string]$LibrePythonArchive,
    [string]$LibreSitePackages,
    [string]$NodeLicensePath,
    [switch]$Offline
)
. (Join-Path $PSScriptRoot 'build-common.ps1')
if (-not $NsisCompiler) {
    $candidates = @((Join-Path ${env:ProgramFiles(x86)} 'NSIS\makensis.exe'), (Join-Path $env:ProgramFiles 'NSIS\makensis.exe'),
        (Join-Path $env:LOCALAPPDATA 'AutoReplyBuild\tools\nsis\makensis.exe'))
    $NsisCompiler = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (-not $NsisCompiler -or -not (Test-Path -LiteralPath $NsisCompiler)) { throw 'Install NSIS 3.13 or set NSIS_EXE for this build.' }
if ($Offline -and (-not $NodeLicensePath -or -not $LibreSitePackages)) {
    throw 'Offline builds require -NodeLicensePath and -LibreSitePackages.'
}

$payload = Reset-StagingDirectory "installer-v$($metadata.version)\payload"
$runtime = Join-Path $payload 'runtime'
New-Item -ItemType Directory -Path $runtime -Force | Out-Null

# Pinned to the official v24.14.0 SHASUMS256 entry for win-x64/node.exe.
$expectedNodeHash = '63c259c81e5d472b5f11c8d506070130cb04a1ecf84b80377a34ed6ec9048088'
$expectedLicenseHash = '4573185d56580da2b890ba34a85a409257640f1c5632eade4300137266194d18'
$nodeFile = Join-Path $runtime 'node.exe'
$licenseFile = Join-Path $runtime 'LICENSE'
$localNode = (Get-Command node).Source
if ((Get-Sha256 $localNode) -eq $expectedNodeHash) {
    Copy-Item -LiteralPath $localNode -Destination $nodeFile -Force
} elseif ($Offline) {
    throw 'Offline builds require Node.js v24.14.0 win-x64 on PATH.'
} else {
    Invoke-WebRequest -Uri 'https://nodejs.org/dist/v24.14.0/win-x64/node.exe' -OutFile $nodeFile -UseBasicParsing
}
if ((Get-Sha256 $nodeFile) -ne $expectedNodeHash) { throw 'Node runtime checksum mismatch.' }
if ($NodeLicensePath) {
    Copy-Item -LiteralPath $NodeLicensePath -Destination $licenseFile -Force
} else {
    Invoke-WebRequest -Uri 'https://raw.githubusercontent.com/nodejs/node/v24.14.0/LICENSE' -OutFile $licenseFile -UseBasicParsing
}
if ((Get-Sha256 $licenseFile) -ne $expectedLicenseHash) { throw 'Node license checksum mismatch.' }

foreach ($directory in @('server', 'extension')) { Copy-Item -LiteralPath (Join-Path $projectRoot $directory) -Destination $payload -Recurse -Force }
foreach ($file in (@('package.json') + $documentation)) { Copy-Item -LiteralPath (Join-Path $projectRoot $file) -Destination $payload -Force }
& (Join-Path $PSScriptRoot 'build-libre-runtime.ps1') -Destination (Join-Path $runtime 'libretranslate') -PythonArchive $LibrePythonArchive -ExistingSitePackages $LibreSitePackages -Offline:$Offline
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$assemblyInfo = Join-Path (Split-Path -Parent $payload) 'AssemblyInfo.cs'
$fileVersion = $metadata.version
if (([version]$fileVersion).Revision -lt 0) { $fileVersion += '.0' }
@"
using System.Reflection;
[assembly: AssemblyVersion("$fileVersion")]
[assembly: AssemblyFileVersion("$fileVersion")]
[assembly: AssemblyInformationalVersion("$($metadata.version)")]
"@ | Set-Content -LiteralPath $assemblyInfo -Encoding UTF8
& $compiler /nologo /target:winexe /reference:System.Security.dll /reference:System.Management.dll "/out:$(Join-Path $payload 'AutoReplyHost.exe')" (Join-Path $projectRoot 'installer\NativeHost.cs') $assemblyInfo
if ($LASTEXITCODE -ne 0) { throw 'Native launcher compilation failed.' }

$publicKey = [Convert]::FromBase64String((Get-Content -LiteralPath (Join-Path $payload 'extension\manifest.json') -Encoding UTF8 -Raw | ConvertFrom-Json).key)
$sha = [Security.Cryptography.SHA256]::Create()
try { $digest = $sha.ComputeHash($publicKey) } finally { $sha.Dispose() }
$extensionId = -join ($digest[0..15] | ForEach-Object { [char](97 + ($_ -shr 4)); [char](97 + ($_ -band 15)) })
$hostManifest = [ordered]@{name='com.autoreply.workflow';description='AutoReply workflow';path='AutoReplyHost.exe';type='stdio';allowed_origins=@("chrome-extension://$extensionId/")}
$hostManifest | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $payload 'native-host.json') -Encoding ASCII

$outputFile = Join-Path $releaseRoot "AutoReply-Setup-$($metadata.version)-win-x64.exe"
& $NsisCompiler "/DAPP_VERSION=$($metadata.version)" "/DFILE_VERSION=$fileVersion" "/DPAYLOAD=$payload" "/DOUTPUT=$outputFile" (Join-Path $projectRoot 'installer\setup.nsi')
if ($LASTEXITCODE -ne 0) { throw 'Installer compilation failed.' }
if ((Get-Item -LiteralPath $outputFile).Length -gt 300MB) { throw 'Bundle exceeds the existing updater size limit.' }
Write-ReleaseIndex
Write-Output $outputFile
