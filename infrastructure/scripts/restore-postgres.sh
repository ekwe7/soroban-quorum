#!/usr/bin/env bash
set -euo pipefail

# Verifies checksum and restores a custom-format PostgreSQL backup.
# Usage:
#   DATABASE_URL=postgresql://user:pass@host:5432/db ./infrastructure/scripts/restore-postgres.sh <backup.dump>
# Or via Docker Compose:
#   POSTGRES_CONTAINER=soroban-quorum-postgres ./infrastructure/scripts/restore-postgres.sh <backup.dump>

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <backup.dump>" >&2
  exit 1
fi

BACKUP_FILE="$1"
CHECKSUM_FILE="${BACKUP_FILE}.sha256"

if [[ ! -f "${BACKUP_FILE}" ]]; then
  echo "Error: backup file not found: ${BACKUP_FILE}" >&2
  exit 1
fi

if [[ -f "${CHECKSUM_FILE}" ]]; then
  sha256sum -c "${CHECKSUM_FILE}"
fi

if [[ -n "${POSTGRES_CONTAINER:-}" ]]; then
  PG_USER="${POSTGRES_USER:-quorum}"
  PG_DB="${POSTGRES_DB:-soroban_quorum}"
  docker exec -i "${POSTGRES_CONTAINER}" pg_restore \
    -U "${PG_USER}" \
    -d "${PG_DB}" \
    --clean \
    --if-exists \
    --no-owner \
    --no-privileges \
    --single-transaction < "${BACKUP_FILE}"
elif [[ -n "${DATABASE_URL:-}" ]]; then
  pg_restore \
    --dbname="${DATABASE_URL}" \
    --clean \
    --if-exists \
    --no-owner \
    --no-privileges \
    --single-transaction \
    "${BACKUP_FILE}"
else
  echo "Error: set either DATABASE_URL or POSTGRES_CONTAINER" >&2
  exit 1
fi

echo "Restore completed from: ${BACKUP_FILE}"
