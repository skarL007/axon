#!/usr/bin/env bash
# Restore the Axon SQLite DB from a snapshot in data/backups/.
# Usage:
#   ./restore.sh                 List available snapshots.
#   ./restore.sh <snapshot.db>   Restore the named snapshot (path or basename).
set -euo pipefail
cd "$(dirname "$0")"

BACKUP_DIR="data/backups"
DB="data/backspace.db"

if [[ -L "$BACKUP_DIR" || ! -d "$BACKUP_DIR" ]]; then
  echo "No valid backups directory at $BACKUP_DIR." >&2
  exit 1
fi

# No arg: list snapshots newest-first and exit.
if [[ $# -eq 0 ]]; then
  shopt -s nullglob
  snaps=("$BACKUP_DIR"/*.db)
  shopt -u nullglob
  sorted_snaps=()
  if [[ ${#snaps[@]} -gt 0 ]]; then
    mapfile -d '' -t sorted_snaps < <(
      for f in "${snaps[@]}"; do
        [[ -f "$f" && ! -L "$f" ]] || continue
        mtime="$(stat -c '%Y' "$f" 2>/dev/null || stat -f '%m' "$f" 2>/dev/null || echo 0)"
        printf '%s\t%s\0' "$mtime" "$f"
      done | sort -z -t$'\t' -k1,1nr
    )
  fi
  if [[ ${#sorted_snaps[@]} -eq 0 ]]; then
    echo "No snapshots found in $BACKUP_DIR."
    exit 0
  fi
  echo "Available snapshots (newest first):"
  for entry in "${sorted_snaps[@]}"; do
    f="${entry#*$'\t'}"
    printf "  %s  (%s)\n" "$(basename -- "$f")" "$(du -h -- "$f" | cut -f1)"
  done
  echo ""
  echo "Restore with: ./restore.sh <snapshot-filename>"
  exit 0
fi

# Resolve the snapshot to a basename inside BACKUP_DIR (restore is always from data/backups/).
SNAP_NAME="$(basename -- "$1")"
if [[ -z "$SNAP_NAME" || "$SNAP_NAME" == "." || "$SNAP_NAME" == ".." || "$SNAP_NAME" == */* ]]; then
  echo "Invalid snapshot name: $SNAP_NAME" >&2
  exit 1
fi
if [[ -L "$BACKUP_DIR/$SNAP_NAME" ]]; then
  echo "Refusing to restore symlink: $BACKUP_DIR/$SNAP_NAME" >&2
  exit 1
fi
if [[ ! -f "$BACKUP_DIR/$SNAP_NAME" ]]; then
  echo "Snapshot not found in $BACKUP_DIR: $SNAP_NAME" >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker is not installed, or is not on PATH." >&2
  exit 1
fi

DOCKER=(docker)
COMPOSE=(docker compose)
if ! docker info >/dev/null 2>&1; then
  if sudo docker info >/dev/null 2>&1; then
    DOCKER=(sudo docker)
    COMPOSE=(sudo docker compose)
  else
    echo "Error: cannot connect to the Docker daemon." >&2
    echo "Is Docker running? Try: sudo systemctl start docker" >&2
    exit 1
  fi
fi

# Validate SQLite header and integrity BEFORE stopping the running container.
validate_snapshot() {
  local snap_path="$BACKUP_DIR/$SNAP_NAME"
  if [[ -r "$snap_path" ]] && command -v python3 >/dev/null 2>&1; then
    python3 - "$snap_path" <<'PY'
import sqlite3, sys
p = sys.argv[1]
with open(p, 'rb') as f:
    if f.read(16) != b'SQLite format 3\x00':
        sys.exit(1)
con = sqlite3.connect(f'file:{p}?mode=ro&immutable=1', uri=True, timeout=5)
try:
    row = con.execute('PRAGMA integrity_check;').fetchone()
    if not row or str(row[0]).lower() != 'ok':
        sys.exit(1)
finally:
    con.close()
PY
    return $?
  fi

  if [[ -r "$snap_path" ]] && command -v sqlite3 >/dev/null 2>&1; then
    [[ "$(head -c 15 "$snap_path" 2>/dev/null | tr -d '\0')" == "SQLite format 3" ]] || return 1
    [[ "$(sqlite3 -readonly "$snap_path" 'PRAGMA integrity_check;' 2>/dev/null | head -1)" == "ok" ]]
    return $?
  fi

  local running_containers
  running_containers="$("${DOCKER[@]}" ps --format '{{.Names}}' 2>/dev/null || true)"
  if [[ $'\n'"$running_containers"$'\n' == *$'\n'backspace$'\n'* ]]; then
    "${DOCKER[@]}" exec -e SNAP_NAME="$SNAP_NAME" -w /app/packages/server backspace node -e '
      const fs = require("fs");
      const Database = require("better-sqlite3");
      const p = "/app/data/backups/" + process.env.SNAP_NAME;
      if (fs.lstatSync(p).isSymbolicLink()) process.exit(1);
      const fd = fs.openSync(p, "r");
      const buf = Buffer.alloc(16);
      fs.readSync(fd, buf, 0, 16, 0);
      fs.closeSync(fd);
      if (!buf.equals(Buffer.from("SQLite format 3\0"))) process.exit(1);
      const db = new Database(p, { readonly: true });
      const res = db.pragma("integrity_check", { simple: true });
      db.close();
      if (String(res).toLowerCase() !== "ok") process.exit(1);
    '
    return $?
  fi

  "${DOCKER[@]}" run --rm -v "$(pwd)/data:/data:ro" alpine sh -c '
    set -eu
    [ ! -L "/data/backups/$1" ] && [ -f "/data/backups/$1" ]
    magic="$(dd if="/data/backups/$1" bs=1 count=16 2>/dev/null | od -An -tx1 | tr -d " \n")"
    [ "$magic" = "53514c69746520666f726d6174203300" ]
  ' sh "$SNAP_NAME"
}

echo "Validating snapshot integrity ($BACKUP_DIR/$SNAP_NAME)..."
if ! validate_snapshot; then
  echo "Error: $BACKUP_DIR/$SNAP_NAME is not a valid/intact SQLite database. Aborting without stopping backspace." >&2
  exit 1
fi

echo "About to restore: $BACKUP_DIR/$SNAP_NAME"
echo "This will REPLACE $DB. The current DB is saved first as a pre-restore snapshot."
read -rp "Continue? [y/N] " yn || yn=""
[[ "${yn,,}" == "y" ]] || { echo "Aborted."; exit 0; }

echo "[1/3] Stopping backspace container..."
"${COMPOSE[@]}" stop backspace

# data/backspace.db and data/backups/ are container-owned (uid 1000, the non-root runtime
# user). Do the swap inside a throwaway root container, writing to a temp file owned by
# 1000:1000 and atomically renaming so hardened `user: 1000:1000` containers never hit
# SQLITE_READONLY.
TS="$(date -u +%Y%m%dT%H%M%S)"
echo "[2/3] Swapping DB inside a root container (pre-restore copy + WAL clear + atomic install)..."
"${DOCKER[@]}" run --rm -v "$(pwd)/data:/data" alpine sh -c '
  set -eu
  if [ -L "/data/backups/$2" ] || [ ! -f "/data/backups/$2" ]; then
    echo "Refusing to restore invalid or symlinked snapshot: $2" >&2
    exit 1
  fi
  if [ -f /data/backspace.db ]; then
    cp -p /data/backspace.db "/data/backups/backspace-$1-pre-restore.db.tmp"
    chown 1000:1000 "/data/backups/backspace-$1-pre-restore.db.tmp"
    mv -f "/data/backups/backspace-$1-pre-restore.db.tmp" "/data/backups/backspace-$1-pre-restore.db"
  fi
  rm -f /data/backspace.db-wal /data/backspace.db-shm
  cp "/data/backups/$2" /data/backspace.db.restoring
  chown 1000:1000 /data/backspace.db.restoring
  chmod 600 /data/backspace.db.restoring
  mv -f /data/backspace.db.restoring /data/backspace.db
' sh "$TS" "$SNAP_NAME"

echo "[3/3] Starting backspace container..."
"${COMPOSE[@]}" start backspace
echo "Done. Watch health: ${COMPOSE[*]} logs -f backspace"
