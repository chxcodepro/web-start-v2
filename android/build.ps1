param(
    [string]$Sdk = $env:ANDROID_HOME,
    [string]$Jdk = $env:JAVA_HOME,
    [string]$Tools = '37.0.0',
    [string]$Platform = 'android-37'
)
$ErrorActionPreference = 'Stop'
$env:JAVA_HOME = $Jdk
$bin = Join-Path $Jdk 'bin'
$bt = Join-Path $Sdk "build-tools\$Tools"
$android = Join-Path $Sdk "platforms\$Platform\android.jar"
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root 'artifacts/android'
$work = Join-Path $root ("artifacts/tmp/android-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $out,"$work/classes","$work/tests" | Out-Null
$env:TEMP = $work
$env:TMP = $work
$env:ANDROID_USER_HOME = $work
$env:JAVA_TOOL_OPTIONS = "-Djava.io.tmpdir=""$work"""
function Invoke-BuildTool([string]$Command, [string[]]$Parameters) {
    & $Command @Parameters
    if ($LASTEXITCODE -ne 0) { throw "Build failed ($LASTEXITCODE) $Command" }
}
Push-Location $PSScriptRoot
try {
    $cache = Join-Path $root 'artifacts/tmp/android-deps'
    New-Item -ItemType Directory -Force -Path $cache | Out-Null
    $packages = [ordered]@{
        'com/squareup/okhttp3/okhttp/4.12.0/okhttp-4.12.0.jar' = 'B1050081B14BB7A3A7E55A4D3EF01B5DCFABC453B4573A4FC019767191D5F4E0'
        'com/squareup/okio/okio-jvm/3.6.0/okio-jvm-3.6.0.jar' = '67543F0736FC422AE927ED0E504B98BC5E269FDA0D3500579337CB713DA28412'
        'org/jetbrains/kotlin/kotlin-stdlib/1.9.10/kotlin-stdlib-1.9.10.jar' = '55E989C512B80907799F854309F3BC7782C5B3D13932442D0379D5C472711504'
    }
    $dependencies = foreach ($item in $packages.Keys) {
        $dest = Join-Path $cache (Split-Path -Leaf $item)
        if (!(Test-Path $dest)) { Invoke-WebRequest "https://repo.maven.apache.org/maven2/$item" -OutFile $dest }
        if ((Get-FileHash $dest).Hash -ne $packages[$item]) { throw "Invalid dependency $item" }
        $dest
    }
    Invoke-BuildTool "$bin/javac.exe" @('-encoding','UTF-8','-d',"$work/tests",'src/ClipPolicy.java','src/Pairing.java','tests/PolicyTest.java','tests/PairingTest.java')
    Invoke-BuildTool "$bin/java.exe" @('-cp',"$work/tests",'com.chxpro.webstart.clip.PolicyTest')
    Invoke-BuildTool "$bin/java.exe" @('-cp',"$work/tests",'com.chxpro.webstart.clip.PairingTest')
    $sources = (Get-ChildItem src -Recurse -Filter '*.java').FullName
    Invoke-BuildTool "$bin/javac.exe" (@('-source','8','-target','8','-encoding','UTF-8','-bootclasspath',"$bt/core-lambda-stubs.jar;$android",'-cp',($dependencies -join ';'),'-d',"$work/classes") + $sources)
    Invoke-BuildTool "$bin/jar.exe" @('cf',"$work/session.jar",'-C',"$work/classes",'.')
    Invoke-BuildTool "$bin/java.exe" (@('-cp',"$bt/lib/d8.jar",'com.android.tools.r8.R8','--release','--lib',$android,'--min-api','29','--pg-conf','shrink.pro','--output',"$work/sync.jar","$work/session.jar") + $dependencies)
    $version = (Get-Content -Encoding UTF8 -LiteralPath 'module/module.prop' | Where-Object { $_ -match '^version=' }) -replace '^version=', ''
    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid module version' }
    $zip = Join-Path $out "WebStartClip-$version.zip"
    $stream = [IO.File]::Open($zip, [IO.FileMode]::Create)
    $archive = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create)
    try {
        $moduleRoot = (Resolve-Path -LiteralPath 'module').Path
        foreach ($file in Get-ChildItem module -File -Recurse) {
            $name = [IO.Path]::GetRelativePath($moduleRoot, $file.FullName).Replace('\','/')
            $entry = $archive.CreateEntry($name)
            $writer = [IO.StreamWriter]::new($entry.Open(), [Text.UTF8Encoding]::new($false))
            try { $writer.Write([IO.File]::ReadAllText($file.FullName).Replace("`r`n","`n").TrimEnd() + "`n") }
            finally { $writer.Dispose() }
        }
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, "$work/sync.jar", 'sync.jar') | Out-Null
    } finally { $archive.Dispose(); $stream.Dispose() }
    Get-FileHash -Algorithm SHA256 -Path $zip | Format-List
} finally { Pop-Location }
