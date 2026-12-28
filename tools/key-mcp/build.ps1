param([Parameter(Mandatory)][string]$Compiler)
$ErrorActionPreference = 'Stop'
$base = Join-Path $PSScriptRoot '..\..\artifacts\tmp\key-mcp'
New-Item -ItemType Directory -Path $base -Force | Out-Null
$base = (Resolve-Path $base).Path
$env:UV_CACHE_DIR = Join-Path $base 'uv-cache'
$env:PYINSTALLER_CONFIG_DIR = Join-Path $base 'pyinstaller-cache'
$env:TEMP = $base
$env:TMP = $base
$env:PYTHONDONTWRITEBYTECODE = '1'
uv cache dir
if ($LASTEXITCODE) { throw 'uv cache' }
$python = Join-Path $base 'venv\Scripts\python.exe'
if (!(Test-Path -LiteralPath $python)) {
    uv venv --no-python-downloads --python 3.13 "$base\venv"
    if ($LASTEXITCODE) { throw 'Python 3.13 required' }
}
uv pip install --python $python pyinstaller==6.22.3
if ($LASTEXITCODE) { throw 'Dependencies' }
& $python -B -m PyInstaller --noupx -y --onedir --name WebStartKeys --specpath $base --workpath "$base\work" --distpath "$base\dist" "$PSScriptRoot\bridge.py"
if ($LASTEXITCODE) { throw 'PyInstaller' }
& $Compiler /Qp "/DPayload=$base\dist\WebStartKeys" "/O$base" "$PSScriptRoot\setup.iss"
if ($LASTEXITCODE) { throw 'Setup failed' }
$target = Join-Path $PSScriptRoot '..\..\artifacts\key-mcp'
New-Item -ItemType Directory -Path $target -Force | Out-Null
Move-Item -LiteralPath "$base\WebStartKeys-Setup.exe" -Destination (Join-Path $target 'WebStartKeys-Setup.exe') -Force
