# Start the Battle Arena sidecar (Human + Forge AI only by default, bound to 127.0.0.1:8080).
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
$JavaExe = Join-Path $JavaHome "bin\java.exe"
if (-not (Test-Path $JavaExe)) { throw "java.exe not found at $JavaExe. Run arena\scripts\setup.ps1 first." }

$ForgeDir = Join-Path $VendorDir "forge"
$ForgeJar = Get-ChildItem -Path $ForgeDir -Filter "forge-gui-desktop-*-jar-with-dependencies.jar" -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $ForgeJar) { throw "Forge jar not found in $ForgeDir. Run arena\scripts\setup.ps1 first." }

$ClassesDir = Join-Path $Root "server\build\classes"
if (-not (Test-Path $ClassesDir)) {
    & (Join-Path $PSScriptRoot "build.ps1")
}

$Xmx = if ($env:ARENA_XMX) { $env:ARENA_XMX } else { "4g" }
$AllowAgents = if ($env:ARENA_ALLOW_AGENTS) { $env:ARENA_ALLOW_AGENTS } else { "false" }
$HostBind = if ($env:ARENA_HOST) { $env:ARENA_HOST } else { "127.0.0.1" }
$PortBind = if ($env:ARENA_PORT) { $env:ARENA_PORT } else { "8080" }

Push-Location $ForgeDir
try {
    & $JavaExe "-Xmx$Xmx" "-Djava.awt.headless=true" "-Dio.netty.tryReflectionSetAccessible=true" `
        "-Dfile.encoding=UTF-8" "-Dmtgai.root=$Root" "-Dmtgai.forge=$ForgeDir" "-Dmtgai.allowAgents=$AllowAgents" `
        --add-opens java.base/java.lang=ALL-UNNAMED --add-opens java.base/java.util=ALL-UNNAMED `
        -cp "$ClassesDir;$($ForgeJar.FullName)" mtgai.Main --host $HostBind --port $PortBind @args
} finally {
    Pop-Location
}
