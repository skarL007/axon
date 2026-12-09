#!/bin/sh
# When started as root (default Docker Compose / legacy host mounts), make the
# bind-mounted data dir writable by the non-root `node` user without ever
# dereferencing symlinks, then drop privileges via gosu and exec the CMD.
#
# When already started as a non-root UID (e.g. `user: "1000:1000"` under
# `cap_drop: [ALL]`, `no-new-privileges`, `read_only: true`), skip chown/gosu
# and exec directly so hardened containers boot cleanly.
set -e
if [ ! -L /app/data ]; then
  if [ ! -e /app/data/uploads ]; then
    mkdir -p /app/data/uploads 2>/dev/null || true
  fi
fi
if [ "$(id -u)" = "0" ]; then
  if [ ! -L /app/data ] && [ -d /app/data ]; then
    chown -h node:node /app/data 2>/dev/null || true
  fi
  if [ ! -L /app/data/uploads ] && [ -d /app/data/uploads ]; then
    chown -h node:node /app/data/uploads 2>/dev/null || true
  fi
  if [ ! -L /app/data ] && [ -d /app/data ]; then
    find /app/data ! -type l ! -user node -exec chown -h node:node {} + 2>/dev/null || \
      echo "docker-entrypoint: warning: could not chown /app/data; continuing (ensure it is writable by uid 1000)"
  fi
  exec gosu node "$@"
fi
exec "$@"
