#!/usr/bin/env bash
# Compile the Battle Arena Java server against the pinned Forge jar.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VENDOR_DIR="${ARENA_VENDOR_DIR:-$ROOT/vendor}"
JAVA_HOME="${JAVA_HOME:-$VENDOR_DIR/jdk}"
FORGE_JAR="$(ls "$VENDOR_DIR"/forge/forge-gui-desktop-*-jar-with-dependencies.jar | head -1)"
OUT="$ROOT/server/build"
rm -rf "$OUT" && mkdir -p "$OUT/classes"
find "$ROOT/server/src" -name '*.java' > "$OUT/sources.txt"
"$JAVA_HOME/bin/javac" -nowarn -encoding UTF-8 --release 17 -cp "$FORGE_JAR" -d "$OUT/classes" @"$OUT/sources.txt"
echo "Built Battle Arena server into $OUT/classes"
