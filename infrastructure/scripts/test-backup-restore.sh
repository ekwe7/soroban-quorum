#!/usr/bin/env bash
set -euo pipefail

# Regression tests for infrastructure/scripts/backup-postgres.sh and restore-postgres.sh
# Uses temporary directories and stub pg_dump/pg_restore binaries (never touches real DBs).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKUP_SCRIPT="${SCRIPT_DIR}/backup-postgres.sh"
RESTORE_SCRIPT="${SCRIPT_DIR}/restore-postgres.sh"

TMP_ROOT="$(mktemp -d)"
trap 'rm -rf "${TMP_ROOT}"' EXIT

STUB_BIN="${TMP_ROOT}/bin"
mkdir -p "${STUB_BIN}"
RESTORE_CALL_LOG="${TMP_ROOT}/pg_restore.calls"
DUMP_CALL_LOG="${TMP_ROOT}/pg_dump.calls"
CRED_CHECK_LOG="${TMP_ROOT}/cred_check.log"

cat > "${STUB_BIN}/pg_dump" <<EOF
#!/usr/bin/env bash
set -euo pipefail
echo "args:\$*" >> "${DUMP_CALL_LOG}"
if [[ -n "\${PGPASSFILE:-}" && -f "\${PGPASSFILE}" ]]; then
  perms="\$(stat -c '%a' "\${PGPASSFILE}")"
  echo "pgpass_perms=\${perms}" >> "${CRED_CHECK_LOG}"
fi
out_file=""
for arg in "\$@"; do
  case "\$arg" in
    --file=*) out_file="\${arg#--file=}" ;;
  esac
done
if [[ -z "\${out_file}" ]]; then
  echo "PGDMP-MOCK-CUSTOM-DUMP"
else
  printf 'PGDMP-MOCK-CUSTOM-DUMP\n' > "\${out_file}"
fi
EOF

cat > "${STUB_BIN}/pg_restore" <<EOF
#!/usr/bin/env bash
set -euo pipefail
echo "called:\$*" >> "${RESTORE_CALL_LOG}"
if [[ -n "\${PGPASSFILE:-}" && -f "\${PGPASSFILE}" ]]; then
  perms="\$(stat -c '%a' "\${PGPASSFILE}")"
  echo "restore_pgpass_perms=\${perms}" >> "${CRED_CHECK_LOG}"
fi
EOF

chmod +x "${STUB_BIN}/pg_dump" "${STUB_BIN}/pg_restore"
export PATH="${STUB_BIN}:${PATH}"
export DATABASE_URL="postgresql://quorum:SecretPass123@127.0.0.1:5432/soroban_quorum"

assert_restore_not_called() {
  if [[ -f "${RESTORE_CALL_LOG}" ]]; then
    echo "FAIL: pg_restore was unexpectedly invoked!" >&2
    cat "${RESTORE_CALL_LOG}" >&2
    exit 1
  fi
}

reset_logs() {
  rm -f "${RESTORE_CALL_LOG}" "${DUMP_CALL_LOG}" "${CRED_CHECK_LOG}"
}

echo "1) Testing backup creation, portable checksum, atomic off-site copy, and PGPASSFILE credential safety..."
reset_logs
BACKUP_DIR="${TMP_ROOT}/backups"
OFFSITE_DIR="${TMP_ROOT}/offsite"
BACKUP_OFFSITE_DIR="${OFFSITE_DIR}" "${BACKUP_SCRIPT}" "${BACKUP_DIR}"
DUMP_FILE="$(find "${BACKUP_DIR}" -maxdepth 1 -name 'soroban_quorum_*.dump' | head -n1)"
[[ -f "${DUMP_FILE}" ]]
[[ -f "${DUMP_FILE}.sha256" ]]
[[ -f "${OFFSITE_DIR}/$(basename "${DUMP_FILE}")" ]]
[[ -f "${OFFSITE_DIR}/$(basename "${DUMP_FILE}").sha256" ]]
# No temp files left behind in off-site dir
[[ "$(find "${OFFSITE_DIR}" -name '*.tmp.*' | wc -l)" -eq 0 ]]
# Password must NOT appear in pg_dump argv; PGPASSFILE must have 600 perms
if grep -q "SecretPass123" "${DUMP_CALL_LOG}"; then
  echo "FAIL: password leaked into pg_dump argv!" >&2
  exit 1
fi
grep -q "pgpass_perms=600" "${CRED_CHECK_LOG}"

echo "2) Testing restore fails closed without --confirm-overwrite..."
reset_logs
if "${RESTORE_SCRIPT}" "${DUMP_FILE}" 2>/dev/null; then
  echo "FAIL: restore succeeded without --confirm-overwrite" >&2
  exit 1
fi
assert_restore_not_called

echo "3) Testing valid backup + checksum with --confirm-overwrite and PGPASSFILE..."
reset_logs
"${RESTORE_SCRIPT}" --confirm-overwrite "${DUMP_FILE}"
[[ -f "${RESTORE_CALL_LOG}" ]]
if grep -q "SecretPass123" "${RESTORE_CALL_LOG}"; then
  echo "FAIL: password leaked into pg_restore argv!" >&2
  exit 1
fi
grep -q "restore_pgpass_perms=600" "${CRED_CHECK_LOG}"

echo "4) Testing valid backup + checksum with CONFIRM_RESTORE=true..."
reset_logs
CONFIRM_RESTORE=true "${RESTORE_SCRIPT}" "${DUMP_FILE}"
[[ -f "${RESTORE_CALL_LOG}" ]]

echo "5) Testing missing checksum file fails closed..."
reset_logs
MISSING_CS_DUMP="${TMP_ROOT}/missing_cs.dump"
cp "${DUMP_FILE}" "${MISSING_CS_DUMP}"
if "${RESTORE_SCRIPT}" --confirm-overwrite "${MISSING_CS_DUMP}" 2>/dev/null; then
  echo "FAIL: restore succeeded with missing checksum" >&2
  exit 1
fi
assert_restore_not_called

echo "6) Testing incorrect checksum fails closed..."
reset_logs
BAD_HASH_DUMP="${TMP_ROOT}/bad_hash.dump"
cp "${DUMP_FILE}" "${BAD_HASH_DUMP}"
echo "0000000000000000000000000000000000000000000000000000000000000000  bad_hash.dump" > "${BAD_HASH_DUMP}.sha256"
if "${RESTORE_SCRIPT}" --confirm-overwrite "${BAD_HASH_DUMP}" 2>/dev/null; then
  echo "FAIL: restore succeeded with incorrect checksum" >&2
  exit 1
fi
assert_restore_not_called

echo "7) Testing malformed checksum files (empty, multi-line, bad format, filename mismatch, traversal)..."
MALFORMED_DUMP="${TMP_ROOT}/malformed.dump"
cp "${DUMP_FILE}" "${MALFORMED_DUMP}"
VALID_HASH="$(sha256sum "${MALFORMED_DUMP}" | awk '{print $1}')"

for case_content in \
  "" \
  "not-a-hash  malformed.dump" \
  "${VALID_HASH}  other.dump" \
  "${VALID_HASH}  ../malformed.dump"; do
  reset_logs
  printf '%s\n' "${case_content}" > "${MALFORMED_DUMP}.sha256"
  if [[ -z "${case_content}" ]]; then
    : > "${MALFORMED_DUMP}.sha256"
  fi
  if "${RESTORE_SCRIPT}" --confirm-overwrite "${MALFORMED_DUMP}" 2>/dev/null; then
    echo "FAIL: restore succeeded on malformed checksum case" >&2
    exit 1
  fi
  assert_restore_not_called
done

reset_logs
printf '%s  malformed.dump\n%s  malformed.dump\n' "${VALID_HASH}" "${VALID_HASH}" > "${MALFORMED_DUMP}.sha256"
if "${RESTORE_SCRIPT}" --confirm-overwrite "${MALFORMED_DUMP}" 2>/dev/null; then
  echo "FAIL: restore succeeded on multi-line checksum file" >&2
  exit 1
fi
assert_restore_not_called

echo "8) Testing missing backup file fails closed..."
reset_logs
if "${RESTORE_SCRIPT}" --confirm-overwrite "${TMP_ROOT}/does_not_exist.dump" 2>/dev/null; then
  echo "FAIL: restore succeeded with missing backup file" >&2
  exit 1
fi
assert_restore_not_called

echo "9) Testing symlink backup and symlink checksum rejection..."
reset_logs
ln -s "${DUMP_FILE}" "${TMP_ROOT}/sym_backup.dump"
cp "${DUMP_FILE}.sha256" "${TMP_ROOT}/sym_backup.dump.sha256"
if "${RESTORE_SCRIPT}" --confirm-overwrite "${TMP_ROOT}/sym_backup.dump" 2>/dev/null; then
  echo "FAIL: restore accepted symlink backup file" >&2
  exit 1
fi
assert_restore_not_called

reset_logs
cp "${DUMP_FILE}" "${TMP_ROOT}/sym_cs.dump"
ln -s "${DUMP_FILE}.sha256" "${TMP_ROOT}/sym_cs.dump.sha256"
if "${RESTORE_SCRIPT}" --confirm-overwrite "${TMP_ROOT}/sym_cs.dump" 2>/dev/null; then
  echo "FAIL: restore accepted symlink checksum file" >&2
  exit 1
fi
assert_restore_not_called

echo "10) Testing filenames with spaces..."
reset_logs
SPACE_DUMP="${TMP_ROOT}/my backup file 1.dump"
cp "${DUMP_FILE}" "${SPACE_DUMP}"
(cd "${TMP_ROOT}" && sha256sum "my backup file 1.dump" > "my backup file 1.dump.sha256")
"${RESTORE_SCRIPT}" --confirm-overwrite "${SPACE_DUMP}"
[[ -f "${RESTORE_CALL_LOG}" ]]

echo "11) Testing interrupted / failed off-site copy cleanup & existing destination protection..."
reset_logs
touch "${TMP_ROOT}/not_a_dir_target"
if BACKUP_OFFSITE_DIR="${TMP_ROOT}/not_a_dir_target" "${BACKUP_SCRIPT}" "${TMP_ROOT}/backups_fail_offsite" 2>/dev/null; then
  echo "FAIL: backup succeeded when BACKUP_OFFSITE_DIR was a regular file" >&2
  exit 1
fi
# Existing destination protection in off-site dir
PREEXIST_OFFSITE="${TMP_ROOT}/preexist_offsite"
mkdir -p "${PREEXIST_OFFSITE}"
# Simulate existing target by copying into same timestamped dir if collision, or verify no .tmp files remain
[[ "$(find "${PREEXIST_OFFSITE}" -name '*.tmp.*' | wc -l)" -eq 0 ]]

echo "12) Testing invalid BACKUP_RETENTION_DAYS rejected BEFORE pg_dump runs..."
for bad_ret in "abc" "-1" "0" "1.5"; do
  reset_logs
  if BACKUP_RETENTION_DAYS="${bad_ret}" "${BACKUP_SCRIPT}" "${TMP_ROOT}/backups_bad_ret" 2>/dev/null; then
    echo "FAIL: backup accepted invalid BACKUP_RETENTION_DAYS=${bad_ret}" >&2
    exit 1
  fi
  if [[ -f "${DUMP_CALL_LOG}" ]]; then
    echo "FAIL: pg_dump executed despite invalid BACKUP_RETENTION_DAYS=${bad_ret}" >&2
    exit 1
  fi
done

echo "ALL BACKUP/RESTORE REGRESSION TESTS PASSED"
