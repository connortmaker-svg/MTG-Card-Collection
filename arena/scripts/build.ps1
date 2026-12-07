# Compile the Battle Arena Java server against the pinned Forge jar.
$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$VendorDir = if ($env:ARENA_VENDOR_DIR) {
    $env:ARENA_VENDOR_DIR
} elseif (Test-Path (Join-Path $Root "vendor\forge")) {
    Join-Path $Root "vendor"
} elseif (Test-Path (Join-Path $env:USERPROFILE ".gemini\antigravity\scratch\mtg_agent_arena\vendor\forge")) {
    Join-Path $env:USERPROFILE ".gemini\antigravity\scratch\mtg_agent_arena\vendor"
} else {
    Join-Path $Root "vendor"
}

$JavaHome = if ($env:JAVA_HOME) { $env:JAVA_HOME } else { Join-Path $VendorDir "jdk" }
$JavacExe = Join-Path $JavaHome "bin\javac.exe"
if (-not (Test-Path $JavacExe)) { throw "javac.exe not found at $JavacExe. Run arena\scripts\setup.ps1 first." }

$ForgeDir = Join-Path $VendorDir "forge"
$ForgeJar = Get-ChildItem -Path $ForgeDir -Filter "forge-gui-desktop-*-jar-with-dependencies.jar" -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $ForgeJar) { throw "Forge jar not found in $ForgeDir. Run arena\scripts\setup.ps1 first." }

$OutDir = Join-Path $Root "server\build"
$ClassesDir = Join-Path $OutDir "classes"
if (Test-Path $OutDir) { Remove-Item $OutDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $ClassesDir | Out-Null

$SourcesFile = Join-Path $OutDir "sources.txt"
$JavaFiles = Get-ChildItem -Path (Join-Path $Root "server\src") -Recurse -Filter "*.java" | ForEach-Object {
    '"' + ($_.FullName -replace '\\', '/') + '"'
}
[System.IO.File]::WriteAllLines($SourcesFile, $JavaFiles, [System.Text.UTF8Encoding]::new($false))

& $JavacExe -nowarn -encoding UTF-8 --release 17 -cp $ForgeJar.FullName -d $ClassesDir "@$SourcesFile"
if ($LASTEXITCODE -ne 0) { throw "javac failed with exit code $LASTEXITCODE" }

Write-Host "Built Battle Arena server into $ClassesDir"
