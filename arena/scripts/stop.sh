#!/usr/bin/env bash
# Stop a running mtgai server started with scripts/run.sh
pids=$(pgrep -f "java.*mtgai[.]Main" || true)
[ -n "$pids" ] && kill $pids && echo "stopped $pids" || echo "not running"
