#!/usr/bin/env bash
set -euo pipefail

# Creates a verified custom-format PostgreSQL backup + SHA-256 checksum.
# Usage:
#   DATABASE_URL=postgresql://user:pass@host:5432/db ./infrastructure/scripts/backup-postgres.sh [output_dir]
# Or via Docker Compose:
#   POSTGRES_CONTAINER=soroban-quorum-postgres ./infrastructure/scripts/backup-postgres.sh [output_dir]

OUTPUT_DIR="${1:-./backups}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_FILE="${OUTPUT_DIR}/soroban_quorum_${TIMESTAMP}.dump"
CHECKSUM_FILE="${BACKUP_FILE}.sha256"

mkdir -p "${OUTPUT_DIR}"

if [[ -n "${POSTGRES_CONTAINER:-}" ]]; then
  PG_USER="${POSTGRES_USER:-quorum}"
  PG_DB="${POSTGRES_DB:-soroban_quorum}"
  docker exec "${POSTGRES_CONTAINER}" pg_dump \
    -U "${PG_USER}" \
    -d "${PG_DB}" \
    --format=custom \
    --no-owner \
    --no-privileges > "${BACKUP_FILE}"
elif [[ -n "${DATABASE_URL:-}" ]]; then
  pg_dump "${DATABASE_URL}" \
    --format=custom \
    --no-owner \
    --no-privileges \
    --file="${BACKUP_FILE}"
else
  echo "Error: set either DATABASE_URL or POSTGRES_CONTAINER" >&2
  exit 1
fi

sha256sum "${BACKUP_FILE}" > "${CHECKSUM_FILE}"
echo "Backup created: ${BACKUP_FILE}"
echo "Checksum written: ${CHECKSUM_FILE}"
