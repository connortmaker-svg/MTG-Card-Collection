#!/usr/bin/env bash
# One-time setup for the Battle Arena sidecar (Linux):
# Downloads pinned Java 21 JDK + pinned Forge 2.0.16 into arena/vendor/ and compiles the server.
# Once installed, Forge is pinned and NEVER auto-updates.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FORGE_VERSION="2.0.16"
VENDOR_DIR="${ARENA_VENDOR_DIR:-$ROOT/vendor}"
mkdir -p "$VENDOR_DIR" "$ROOT/data/forge-user" "$ROOT/data/forge-cache"
cd "$VENDOR_DIR"

if [ ! -x jdk/bin/java ]; then
  echo "Downloading JDK 21..."
  curl -sL -o jdk.tar.gz "https://api.adoptium.net/v3/binary/latest/21/ga/linux/x64/jdk/hotspot/normal/eclipse"
  tar xzf jdk.tar.gz && rm jdk.tar.gz && mv jdk-21* jdk
else
  echo "JDK 21 already installed (skipping download)."
fi

if ! ls forge/forge-gui-desktop-*-jar-with-dependencies.jar >/dev/null 2>&1; then
  echo "Downloading pinned Forge $FORGE_VERSION (~300 MB, one-time)..."
  curl -sL -o forge.tar.bz2 "https://github.com/Card-Forge/forge/releases/download/forge-$FORGE_VERSION/forge-installer-$FORGE_VERSION.tar.bz2"
  mkdir -p forge && tar xjf forge.tar.bz2 -C forge && rm forge.tar.bz2
else
  echo "Forge already installed in $VENDOR_DIR/forge (pinned — auto-update disabled)."
fi

# Keep Forge's preferences and caches strictly inside arena/data/
printf "userDir=%s\ncacheDir=%s\n" "$ROOT/data/forge-user" "$ROOT/data/forge-cache" > forge/forge.profile.properties
bash "$ROOT/scripts/build.sh"
echo "Arena setup complete. Start with: bash arena/scripts/run.sh"
