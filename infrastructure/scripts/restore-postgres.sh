#!/usr/bin/env bash
set -euo pipefail

# Verifies checksum (fail-closed) and restores a custom-format PostgreSQL backup.
# Usage:
#   DATABASE_URL=postgresql://user:pass@host:5432/db ./infrastructure/scripts/restore-postgres.sh --confirm-overwrite <backup.dump>
# Or via Docker Compose:
#   POSTGRES_CONTAINER=soroban-quorum-postgres CONFIRM_RESTORE=true ./infrastructure/scripts/restore-postgres.sh <backup.dump>

CONFIRM_OVERWRITE="${CONFIRM_RESTORE:-false}"
BACKUP_FILE=""
TMP_PGPASS_FILE=""

cleanup_tmp() {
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

while [[ $# -gt 0 ]]; do
  case "$1" in
    --confirm-overwrite)
      CONFIRM_OVERWRITE="true"
      shift
      ;;
    -h|--help)
      echo "Usage: $0 [--confirm-overwrite] <backup.dump>"
      echo "Requires <backup.dump>.sha256 and either --confirm-overwrite or CONFIRM_RESTORE=true."
      exit 0
      ;;
    --)
      shift
      break
      ;;
    -*)
      echo "Error: unknown option: $1" >&2
      exit 1
      ;;
    *)
      if [[ -n "${BACKUP_FILE}" ]]; then
        echo "Error: unexpected extra argument: $1" >&2
        exit 1
      fi
      BACKUP_FILE="$1"
      shift
      ;;
  esac
done

if [[ -z "${BACKUP_FILE}" && $# -gt 0 ]]; then
  BACKUP_FILE="$1"
fi

if [[ -z "${BACKUP_FILE}" ]]; then
  echo "Usage: $0 [--confirm-overwrite] <backup.dump>" >&2
  exit 1
fi

CHECKSUM_FILE="${BACKUP_FILE}.sha256"

if [[ -L "${BACKUP_FILE}" ]]; then
  echo "Error: refusing symbolic link as backup file: ${BACKUP_FILE}" >&2
  exit 1
fi

if [[ ! -f "${BACKUP_FILE}" ]]; then
  echo "Error: backup file not found: ${BACKUP_FILE}" >&2
  exit 1
fi

if [[ ! -s "${BACKUP_FILE}" ]]; then
  echo "Error: backup file is empty: ${BACKUP_FILE}" >&2
  exit 1
fi

if [[ -L "${CHECKSUM_FILE}" ]]; then
  echo "Error: refusing symbolic link as checksum file: ${CHECKSUM_FILE}" >&2
  exit 1
fi

if [[ ! -f "${CHECKSUM_FILE}" ]]; then
  echo "Error: checksum file missing (fail-closed): ${CHECKSUM_FILE}" >&2
  exit 1
fi

if [[ ! -s "${CHECKSUM_FILE}" ]]; then
  echo "Error: checksum file is empty: ${CHECKSUM_FILE}" >&2
  exit 1
fi

LINE_COUNT="$(wc -l < "${CHECKSUM_FILE}")"
if [[ "${LINE_COUNT}" -ne 1 ]]; then
  echo "Error: malformed checksum file (expected 1 line, got ${LINE_COUNT}): ${CHECKSUM_FILE}" >&2
  exit 1
fi

CHECKSUM_LINE="$(cat "${CHECKSUM_FILE}")"
if [[ ! "${CHECKSUM_LINE}" =~ ^([0-9a-fA-F]{64})[[:space:]][[:space:]\*](.+)$ ]]; then
  echo "Error: malformed checksum format in ${CHECKSUM_FILE}" >&2
  exit 1
fi

EXPECTED_HASH="${BASH_REMATCH[1],,}"
RECORDED_PATH="${BASH_REMATCH[2]}"
BACKUP_BASENAME="$(basename "${BACKUP_FILE}")"
RECORDED_BASENAME="$(basename "${RECORDED_PATH}")"

if [[ "${RECORDED_PATH}" == *".."* || "${RECORDED_BASENAME}" != "${BACKUP_BASENAME}" ]]; then
  echo "Error: checksum target '${RECORDED_PATH}' does not match backup '${BACKUP_BASENAME}'" >&2
  exit 1
fi

ACTUAL_HASH="$(sha256sum "${BACKUP_FILE}" | awk '{print tolower($1)}')"
if [[ "${ACTUAL_HASH}" != "${EXPECTED_HASH}" ]]; then
  echo "Error: checksum verification failed for ${BACKUP_FILE}" >&2
  exit 1
fi

if [[ "${CONFIRM_OVERWRITE}" != "true" ]]; then
  echo "Error: restore overwrites existing database objects (--clean --if-exists). Re-run with --confirm-overwrite or CONFIRM_RESTORE=true." >&2
  exit 1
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
  prepare_pgpass_from_database_url "${DATABASE_URL}"
  pg_restore \
    --dbname="${SAFE_DATABASE_URL}" \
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
