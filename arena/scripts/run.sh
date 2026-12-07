#!/usr/bin/env bash
# Start the Battle Arena sidecar (Human + Forge AI only by default, bound to 127.0.0.1:8080).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VENDOR_DIR="${ARENA_VENDOR_DIR:-$ROOT/vendor}"
JAVA_HOME="${JAVA_HOME:-$VENDOR_DIR/jdk}"
FORGE_DIR="$VENDOR_DIR/forge"
FORGE_JAR="$(ls "$FORGE_DIR"/forge-gui-desktop-*-jar-with-dependencies.jar | head -1)"
XMX="${ARENA_XMX:-3g}"
ALLOW_AGENTS="${ARENA_ALLOW_AGENTS:-false}"
HOST="${ARENA_HOST:-127.0.0.1}"
PORT="${ARENA_PORT:-8080}"

[ -d "$ROOT/server/build/classes" ] || bash "$ROOT/scripts/build.sh"
cd "$FORGE_DIR"
exec "$JAVA_HOME/bin/java" "-Xmx$XMX" -Djava.awt.headless=true -Dio.netty.tryReflectionSetAccessible=true \
  -Dfile.encoding=UTF-8 -Dmtgai.root="$ROOT" -Dmtgai.forge="$FORGE_DIR" -Dmtgai.allowAgents="$ALLOW_AGENTS" \
  --add-opens java.base/java.lang=ALL-UNNAMED --add-opens java.base/java.util=ALL-UNNAMED \
  -cp "$ROOT/server/build/classes:$FORGE_JAR" mtgai.Main --host "$HOST" --port "$PORT" "$@"
