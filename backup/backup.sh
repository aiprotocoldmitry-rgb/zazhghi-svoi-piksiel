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
key="postgres/daily/pixel-heart-postgres-${timestamp}.dump"

cleanup() { rm -f "$file"; }
trap cleanup EXIT

echo "Starting PostgreSQL logical backup: $timestamp"
pg_dump --format=custom --no-owner --no-acl --file="$file" "$DATABASE_URL"
test -s "$file"

aws --endpoint-url "$BACKUP_S3_ENDPOINT" --region "$BACKUP_S3_REGION" \
  s3 cp "$file" "s3://$BACKUP_S3_BUCKET/$key" --only-show-errors

aws --endpoint-url "$BACKUP_S3_ENDPOINT" --region "$BACKUP_S3_REGION" \
  s3api head-object --bucket "$BACKUP_S3_BUCKET" --key "$key" >/dev/null

echo "Backup uploaded and verified: $key ($(stat -c%s "$file") bytes)"
