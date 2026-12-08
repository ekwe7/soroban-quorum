#!/usr/bin/env bash
set -euo pipefail

# Creates a verified custom-format PostgreSQL backup + portable SHA-256 checksum.
# Usage:
#   DATABASE_URL=postgresql://user:pass@host:5432/db ./infrastructure/scripts/backup-postgres.sh [output_dir]
# Or via Docker Compose:
#   POSTGRES_CONTAINER=soroban-quorum-postgres ./infrastructure/scripts/backup-postgres.sh [output_dir]
# Optional:
#   BACKUP_RETENTION_DAYS=14   Prune local soroban_quorum_*.dump(.sha256) older than N days
#   BACKUP_OFFSITE_DIR=/mnt/offsite-backups   Atomically stage, verify, and publish backup + checksum to mounted dir

if [[ -n "${BACKUP_RETENTION_DAYS:-}" && ! "${BACKUP_RETENTION_DAYS}" =~ ^[1-9][0-9]*$ ]]; then
  echo "Error: BACKUP_RETENTION_DAYS must be a positive integer" >&2
  exit 1
fi

OUTPUT_DIR="${1:-./backups}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_NAME="soroban_quorum_${TIMESTAMP}.dump"
BACKUP_FILE="${OUTPUT_DIR}/${BACKUP_NAME}"
CHECKSUM_FILE="${BACKUP_FILE}.sha256"
TMP_BACKUP_FILE="${BACKUP_FILE}.tmp.$$"
TMP_OFFSITE_DUMP=""
TMP_OFFSITE_SUM=""
TMP_PGPASS_FILE=""

cleanup_tmp() {
  rm -f "${TMP_BACKUP_FILE}"
  if [[ -n "${TMP_OFFSITE_DUMP}" ]]; then
    rm -f "${TMP_OFFSITE_DUMP}"
  fi
  if [[ -n "${TMP_OFFSITE_SUM}" ]]; then
    rm -f "${TMP_OFFSITE_SUM}"
  fi
  if [[ -n "${TMP_PGPASS_FILE}" ]]; then
    rm -f "${TMP_PGPASS_FILE}"
  fi
}
trap cleanup_tmp EXIT

prepare_pgpass_from_database_url() {
  { set +x; } 2>/dev/null || true
  local raw_url="$1"
  SAFE_DATABASE_URL="${raw_url}"
  if [[ "${raw_url}" =~ ^(postgres(ql)?://)([^/:@]+):([^@]+)@(.+)$ ]]; then
    local scheme="${BASH_REMATCH[1]}"
    local db_user="${BASH_REMATCH[3]}"
    local db_pass="${BASH_REMATCH[4]}"
    local remainder="${BASH_REMATCH[5]}"
    # Decode basic %XX escapes and escape ':' / '\' for libpq pgpass format.
    local decoded_pass
    decoded_pass="$(printf '%b' "${db_pass//%/\\x}")"
    decoded_pass="${decoded_pass//\\/\\\\}"
    decoded_pass="${decoded_pass//:/\\:}"
    local decoded_user
    decoded_user="$(printf '%b' "${db_user//%/\\x}")"
    decoded_user="${decoded_user//\\/\\\\}"
    decoded_user="${decoded_user//:/\\:}"
    TMP_PGPASS_FILE="$(mktemp)"
    chmod 0600 "${TMP_PGPASS_FILE}"
    printf '*:*:*:%s:%s\n' "${decoded_user}" "${decoded_pass}" > "${TMP_PGPASS_FILE}"
    export PGPASSFILE="${TMP_PGPASS_FILE}"
    SAFE_DATABASE_URL="${scheme}${db_user}@${remainder}"
  fi
}

mkdir -p "${OUTPUT_DIR}"

if [[ -e "${BACKUP_FILE}" || -e "${CHECKSUM_FILE}" ]]; then
  echo "Error: backup target already exists, refusing to overwrite: ${BACKUP_FILE}" >&2
  exit 1
fi

if [[ -n "${POSTGRES_CONTAINER:-}" ]]; then
  PG_USER="${POSTGRES_USER:-quorum}"
  PG_DB="${POSTGRES_DB:-soroban_quorum}"
  docker exec "${POSTGRES_CONTAINER}" pg_dump \
    -U "${PG_USER}" \
    -d "${PG_DB}" \
    --format=custom \
    --no-owner \
    --no-privileges > "${TMP_BACKUP_FILE}"
elif [[ -n "${DATABASE_URL:-}" ]]; then
  prepare_pgpass_from_database_url "${DATABASE_URL}"
  pg_dump "${SAFE_DATABASE_URL}" \
    --format=custom \
    --no-owner \
    --no-privileges \
    --file="${TMP_BACKUP_FILE}"
else
  echo "Error: set either DATABASE_URL or POSTGRES_CONTAINER" >&2
  exit 1
fi

if [[ ! -s "${TMP_BACKUP_FILE}" ]]; then
  echo "Error: pg_dump produced an empty backup file" >&2
  exit 1
fi

mv -n "${TMP_BACKUP_FILE}" "${BACKUP_FILE}"
(
  cd "${OUTPUT_DIR}"
  sha256sum "${BACKUP_NAME}" > "${BACKUP_NAME}.sha256"
)

if [[ -n "${BACKUP_OFFSITE_DIR:-}" ]]; then
  if [[ -e "${BACKUP_OFFSITE_DIR}" && ! -d "${BACKUP_OFFSITE_DIR}" ]]; then
    echo "Error: BACKUP_OFFSITE_DIR is not a directory: ${BACKUP_OFFSITE_DIR}" >&2
    exit 1
  fi
  mkdir -p "${BACKUP_OFFSITE_DIR}"
  OFFSITE_DUMP="${BACKUP_OFFSITE_DIR}/${BACKUP_NAME}"
  OFFSITE_SUM="${OFFSITE_DUMP}.sha256"
  if [[ -e "${OFFSITE_DUMP}" || -e "${OFFSITE_SUM}" ]]; then
    echo "Error: off-site backup target already exists, refusing to overwrite: ${OFFSITE_DUMP}" >&2
    exit 1
  fi

  TMP_OFFSITE_DUMP="${OFFSITE_DUMP}.tmp.$$"
  TMP_OFFSITE_SUM="${OFFSITE_SUM}.tmp.$$"

  # Stage copy in destination directory, verify hash against source, then atomically rename (same filesystem).
  cp -p "${BACKUP_FILE}" "${TMP_OFFSITE_DUMP}"
  SOURCE_HASH="$(awk '{print tolower($1)}' "${CHECKSUM_FILE}")"
  OFFSITE_HASH="$(sha256sum "${TMP_OFFSITE_DUMP}" | awk '{print tolower($1)}')"
  if [[ -z "${SOURCE_HASH}" || "${OFFSITE_HASH}" != "${SOURCE_HASH}" ]]; then
    echo "Error: off-site copy checksum mismatch" >&2
    exit 1
  fi

  cp -p "${CHECKSUM_FILE}" "${TMP_OFFSITE_SUM}"
  mv -n "${TMP_OFFSITE_DUMP}" "${OFFSITE_DUMP}"
  mv -n "${TMP_OFFSITE_SUM}" "${OFFSITE_SUM}"
  TMP_OFFSITE_DUMP=""
  TMP_OFFSITE_SUM=""
  echo "Off-site copy verified: ${OFFSITE_DUMP}"
fi

if [[ -n "${BACKUP_RETENTION_DAYS:-}" ]]; then
  find "${OUTPUT_DIR}" -maxdepth 1 -type f \( -name 'soroban_quorum_*.dump' -o -name 'soroban_quorum_*.dump.sha256' \) -mtime "+${BACKUP_RETENTION_DAYS}" -delete
fi

echo "Backup created: ${BACKUP_FILE}"
echo "Checksum written: ${CHECKSUM_FILE}"
