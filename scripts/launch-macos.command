#!/usr/bin/env bash
set -euo pipefail

# Double-click launcher for macOS Finder
DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$DIR"

# Include common Homebrew & Node paths on Apple Silicon / Intel macOS
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v node >/dev/null 2>&1; then
  osascript -e 'display dialog "Node.js is required to run My MTG Collection.\n\nPlease install Node.js 18+ from https://nodejs.org" buttons {"OK"} default button "OK" with icon stop with title "My MTG Collection"'
  exit 1
fi

if [ ! -d "node_modules" ]; then
  npm install
fi

if [ ! -d "dist" ]; then
  npm run build
fi

nohup npm run desktop >/dev/null 2>&1 &
