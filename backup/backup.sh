#!/usr/bin/env bash
set -Eeuo pipefail

: "${DATABASE_URL:?DATABASE_URL is required}"
: "${BACKUP_S3_ENDPOINT:?BACKUP_S3_ENDPOINT is required}"
: "${BACKUP_S3_REGION:?BACKUP_S3_REGION is required}"
: "${BACKUP_S3_BUCKET:?BACKUP_S3_BUCKET is required}"
: "${AWS_ACCESS_KEY_ID:?AWS_ACCESS_KEY_ID is required}"
: "${AWS_SECRET_ACCESS_KEY:?AWS_SECRET_ACCESS_KEY is required}"

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
file="/tmp/pixel-heart-postgres-${timestamp}.dump"
restore_file="/tmp/pixel-heart-restore-test.dump"
restore_dir="/tmp/pixel-heart-restore-pgdata"
key="postgres/daily/pixel-heart-postgres-${timestamp}.dump"
restore_port=55432

cleanup() {
  if [ -d "$restore_dir" ]; then
    pg_ctl -D "$restore_dir" -m immediate stop >/dev/null 2>&1 || true
  fi
  rm -f "$file" "$restore_file"
  rm -rf "$restore_dir"
}
trap cleanup EXIT

# Verify the newest existing archive on every run. RESTORE_TEST_KEY can still
# override the selection for an explicitly requested historical restore test.
restore_key="${RESTORE_TEST_KEY:-}"
if [ -z "$restore_key" ]; then
  latest_backup="$(aws --endpoint-url "$BACKUP_S3_ENDPOINT" --region "$BACKUP_S3_REGION" \
    s3 ls "s3://$BACKUP_S3_BUCKET/postgres/daily/" | awk 'NF == 4 { print $4 }' \
    | grep -E '^pixel-heart-postgres-[0-9]{8}T[0-9]{6}Z\.dump

echo "Starting PostgreSQL logical backup: $timestamp"
pg_dump --format=custom --no-owner --no-acl --file="$file" "$DATABASE_URL"
test -s "$file"
pg_restore --list "$file" >/dev/null

aws --endpoint-url "$BACKUP_S3_ENDPOINT" --region "$BACKUP_S3_REGION" \
  s3 cp "$file" "s3://$BACKUP_S3_BUCKET/$key" --only-show-errors

aws --endpoint-url "$BACKUP_S3_ENDPOINT" --region "$BACKUP_S3_REGION" \
  s3api head-object --bucket "$BACKUP_S3_BUCKET" --key "$key" >/dev/null

echo "Backup uploaded and verified: $key ($(stat -c%s "$file") bytes)"
 | sort | tail -n 1 || true)"
  if [ -n "$latest_backup" ]; then
    restore_key="postgres/daily/$latest_backup"
  fi
fi

if [ -n "$restore_key" ]; then
  echo "Downloading latest backup for isolated restore test: $restore_key"
  aws --endpoint-url "$BACKUP_S3_ENDPOINT" --region "$BACKUP_S3_REGION" \
    s3 cp "s3://$BACKUP_S3_BUCKET/$restore_key" "$restore_file" --only-show-errors
  test -s "$restore_file"
  pg_restore --list "$restore_file" >/dev/null

  initdb -D "$restore_dir" --auth-local=trust --auth-host=trust >/dev/null
  pg_ctl -D "$restore_dir" -o "-p $restore_port -k /tmp -c listen_addresses=''" -w start >/dev/null
  createdb -h /tmp -p "$restore_port" backup_restore_test
  pg_restore --exit-on-error --no-owner --no-acl -h /tmp -p "$restore_port" \
    -d backup_restore_test "$restore_file"
  table_count="$(psql -h /tmp -p "$restore_port" -d backup_restore_test -Atqc \
    "SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')")"
  echo "RESTORE TEST PASSED: archived dump restored into isolated PostgreSQL; user tables: $table_count"
  pg_ctl -D "$restore_dir" -m fast -w stop >/dev/null
  rm -rf "$restore_dir"
else
  echo "No previous archive found; skipping restore verification for the first backup."
fi

echo "Starting PostgreSQL logical backup: $timestamp"
pg_dump --format=custom --no-owner --no-acl --file="$file" "$DATABASE_URL"
test -s "$file"
pg_restore --list "$file" >/dev/null

aws --endpoint-url "$BACKUP_S3_ENDPOINT" --region "$BACKUP_S3_REGION" \
  s3 cp "$file" "s3://$BACKUP_S3_BUCKET/$key" --only-show-errors

aws --endpoint-url "$BACKUP_S3_ENDPOINT" --region "$BACKUP_S3_REGION" \
  s3api head-object --bucket "$BACKUP_S3_BUCKET" --key "$key" >/dev/null

echo "Backup uploaded and verified: $key ($(stat -c%s "$file") bytes)"
