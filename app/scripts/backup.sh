#!/usr/bin/env bash
# Wisdom OS backup: consistent SQLite snapshot (safe while the app is running — WAL mode).
#
#   ./scripts/backup.sh [output-dir]      (default: ./backups)
#   DATA_DIR=/data ./scripts/backup.sh    (in the Docker container)
#
# ⚠️  A database backup alone is NOT enough. All sensitive fields are encrypted
#     with ENCRYPTION_KEY — without that key the backup is unrecoverable noise.
#     Back up ENCRYPTION_KEY separately (password manager), never next to the DB.
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DATA_DIR="${DATA_DIR:-$APP_DIR/data}"
OUT_DIR="${1:-$APP_DIR/backups}"
DB="$DATA_DIR/wisdom.db"

[ -f "$DB" ] || { echo "No database at $DB (set DATA_DIR?)" >&2; exit 1; }
mkdir -p "$OUT_DIR"

STAMP="$(date +%Y%m%d-%H%M%S)"
DEST="$OUT_DIR/wisdom-$STAMP.db"
sqlite3 "$DB" ".backup '$DEST'"

echo "Backup written: $DEST ($(du -h "$DEST" | cut -f1))"
echo "REMINDER: also back up ENCRYPTION_KEY separately — the backup is unreadable without it."
