# One-time setup for the Battle Arena sidecar (Windows):
# Downloads pinned Java 21 JDK + pinned Forge 2.0.16 into arena\vendor\ (never auto-updates once installed).
$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ForgeVersion = "2.0.16"

$VendorDir = if ($env:ARENA_VENDOR_DIR) { $env:ARENA_VENDOR_DIR } else { Join-Path $Root "vendor" }
$ForgeUserDir = Join-Path $Root "data\forge-user"
$ForgeCacheDir = Join-Path $Root "data\forge-cache"

New-Item -ItemType Directory -Force -Path $VendorDir, $ForgeUserDir, $ForgeCacheDir | Out-Null

$JdkDir = Join-Path $VendorDir "jdk"
$JavaExe = Join-Path $JdkDir "bin\java.exe"
if (-not (Test-Path $JavaExe)) {
    Write-Host "Downloading JDK 21 (Windows x64)..."
    $JdkZip = Join-Path $VendorDir "jdk.zip"
    & curl.exe -sL -o $JdkZip "https://api.adoptium.net/v3/binary/latest/21/ga/windows/x64/jdk/hotspot/normal/eclipse"
    if ($LASTEXITCODE -ne 0) { throw "Failed to download JDK 21" }

    Expand-Archive -Path $JdkZip -DestinationPath $VendorDir -Force
    Remove-Item $JdkZip -Force

    $ExtractedJdk = Get-ChildItem -Path $VendorDir -Directory -Filter "jdk-21*" | Select-Object -First 1
    if (-not $ExtractedJdk) { throw "Extracted JDK directory not found in $VendorDir" }
    if (Test-Path $JdkDir) { Remove-Item $JdkDir -Recurse -Force }
    Rename-Item -Path $ExtractedJdk.FullName -NewName "jdk"
}

$ForgeDir = Join-Path $VendorDir "forge"
$ForgeJar = Get-ChildItem -Path $ForgeDir -Filter "forge-gui-desktop-*-jar-with-dependencies.jar" -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $ForgeJar) {
    Write-Host "Downloading Forge $ForgeVersion (~300 MB)..."
    $ForgeArchive = Join-Path $VendorDir "forge.tar.bz2"
    & curl.exe -sL -o $ForgeArchive "https://github.com/Card-Forge/forge/releases/download/forge-$ForgeVersion/forge-installer-$ForgeVersion.tar.bz2"
    if ($LASTEXITCODE -ne 0) { throw "Failed to download Forge $ForgeVersion" }

    New-Item -ItemType Directory -Force -Path $ForgeDir | Out-Null
    & tar.exe -xjf $ForgeArchive -C $ForgeDir
    if ($LASTEXITCODE -ne 0) { throw "Failed to extract Forge archive" }
    Remove-Item $ForgeArchive -Force
}

# Keep Forge's preferences and caches inside this project (use forward slashes for Java .properties)
$UserDirProp = $ForgeUserDir -replace '\\', '/'
$CacheDirProp = $ForgeCacheDir -replace '\\', '/'
$ProfileProps = "userDir=$UserDirProp`ncacheDir=$CacheDirProp`n"
[System.IO.File]::WriteAllText((Join-Path $ForgeDir "forge.profile.properties"), $ProfileProps, [System.Text.UTF8Encoding]::new($false))

& (Join-Path $PSScriptRoot "build.ps1")
Write-Host "Setup done. Start the server with scripts\run.ps1"
