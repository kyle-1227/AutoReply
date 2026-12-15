param(
    [Parameter(Mandatory)][string]$Destination,
    [string]$PythonArchive,
    [string]$ExistingSitePackages,
    [switch]$Offline
)

$ErrorActionPreference = 'Stop'
if ($Offline -and -not $ExistingSitePackages) { throw 'Offline builds require -ExistingSitePackages.' }
$sha256 = '9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38'
if (-not $PythonArchive) {
    $cache = Join-Path (Split-Path -Parent $PSScriptRoot) 'output/libre-installer-cache'
    New-Item -ItemType Directory -Path $cache -Force | Out-Null
    $PythonArchive = Join-Path $cache 'python-3.13.17-embed-amd64.zip'
    if (-not (Test-Path -LiteralPath $PythonArchive -PathType Leaf) -or
        (Get-FileHash -LiteralPath $PythonArchive -Algorithm SHA256).Hash -ne $sha256) {
        if ($Offline) { throw 'Offline builds require a valid cached Python runtime archive.' }
        $url = 'https://www.python.org/ftp/python/3.13.17/python-3.13.17-embed-amd64.zip'
        $tempFile = Join-Path $cache ([IO.Path]::GetRandomFileName())
        try {
            & curl.exe -fsSL --retry 2 -o $tempFile $url
            if ($LASTEXITCODE -ne 0) { throw 'Python runtime download failed.' }
            if ((Get-FileHash -LiteralPath $tempFile -Algorithm SHA256).Hash -ne $sha256) {
                throw 'Python runtime SHA-256 mismatch.'
            }
            Move-Item -LiteralPath $tempFile -Destination $PythonArchive -Force
        } finally {
            if (Test-Path -LiteralPath $tempFile -PathType Leaf) { Remove-Item -LiteralPath $tempFile -Force }
        }
    }
}
if ((Get-FileHash -LiteralPath $PythonArchive -Algorithm SHA256).Hash -ne $sha256) {
    throw 'Python runtime SHA-256 mismatch.'
}

Expand-Archive -LiteralPath $PythonArchive -DestinationPath $Destination -Force
$site = Join-Path $Destination 'site-packages'
New-Item -ItemType Directory -Path $site -Force | Out-Null
$requirements = Join-Path (Split-Path -Parent $PSScriptRoot) 'installer/libretranslate-requirements.txt'
if ($ExistingSitePackages) {
    & robocopy.exe $ExistingSitePackages $site /E /XD __pycache__ pip 'pip-*.dist-info' /XF '*.pyc' /NJH /NJS /NFL /NDL /NC /NS /NP
    if ($LASTEXITCODE -ge 8) { throw 'Could not stage LibreTranslate packages.' }
} else {
    & py -3.13 -m pip install --disable-pip-version-check --no-compile --target $site -r $requirements
    if ($LASTEXITCODE -ne 0) { throw 'LibreTranslate dependency staging failed.' }
}

@('python313.zip', '.', 'site-packages', 'import site') |
    Set-Content -LiteralPath (Join-Path $Destination 'python313._pth') -Encoding ASCII

# Verify the copied environment with the bundled interpreter, isolated from PATH and the build machine's Python.
$python = Join-Path $Destination 'python.exe'
$check = @'
from importlib.metadata import version
from pathlib import Path
import sys
import warnings
warnings.filterwarnings('error', message='.*doesn.t match a supported version.*', module='requests')
for line in Path(sys.argv[1]).read_text().splitlines():
    if line:
        name, expected = line.split('==')
        if version(name) != expected:
            raise RuntimeError(f'LibreTranslate dependency mismatch: {name}')
from libretranslate.main import main
'@
& $python -I -B -c $check $requirements
if ($LASTEXITCODE -ne 0) { throw 'Bundled LibreTranslate runtime validation failed.' }
