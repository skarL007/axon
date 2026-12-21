#!/usr/bin/env bash
# Trigger a manual DB snapshot inside the running Axon container.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker is not installed, or is not on PATH." >&2
  exit 1
fi

DOCKER=(docker)
if ! docker info >/dev/null 2>&1; then
  if sudo docker info >/dev/null 2>&1; then
    DOCKER=(sudo docker)
  else
    echo "Error: cannot connect to the Docker daemon." >&2
    echo "Is Docker running? Try: sudo systemctl start docker" >&2
    exit 1
  fi
fi

running_containers="$("${DOCKER[@]}" ps --format '{{.Names}}' 2>/dev/null || true)"
if [[ $'\n'"$running_containers"$'\n' != *$'\n'backspace$'\n'* ]]; then
  echo "Error: backspace container is not running." >&2
  exit 1
fi

"${DOCKER[@]}" exec -w /app/packages/server backspace \
  node --import tsx/esm src/scripts/snapshot.ts
