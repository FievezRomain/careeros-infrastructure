#!/usr/bin/env bash
set -euo pipefail
umask 077

cd "$(dirname "$0")/.."
fixture=$(mktemp -d)
prefix="careeros-recovery-$(date +%s)-$$"
from_deps="$prefix-from-deps"; from_auth="$prefix-from-auth"
to_deps="$prefix-to-deps"; to_auth="$prefix-to-auth"
deps() {
  SMOKE_NETWORK="$1-data" docker compose -p "$1" --env-file "$fixture/infra/dependencies/.env" \
    -f infra/dependencies/compose.local.yml -f "$fixture/deps.yml" "${@:2}"
}
auth() {
  docker compose -p "$1" --env-file "$fixture/infra/keycloak/.env" \
    -f infra/keycloak/compose.local.yml -f "$fixture/auth.yml" "${@:2}"
}

mkdir -p "$fixture/infra/"{dependencies,keycloak}
cp infra/dependencies/.env.example "$fixture/infra/dependencies/"
cp infra/keycloak/.env.example "$fixture/infra/keycloak/"
python scripts/bootstrap_local.py --root "$fixture" --files-only
set -a
source "$fixture/infra/dependencies/.env"
source "$fixture/infra/keycloak/.env"
set +a

cat >"$fixture/deps.yml" <<'YAML'
services:
  postgres:
    ports: !reset []
  rabbitmq:
    ports: !override [{target: 15672, host_ip: "127.0.0.1"}]
  object-storage:
    ports: !override [{target: 8333, host_ip: "127.0.0.1"}]
networks:
  data:
    name: "${SMOKE_NETWORK:?}"
YAML
cat >"$fixture/auth.yml" <<'YAML'
services:
  keycloak:
    ports: !override [{target: 8080, host_ip: "127.0.0.1"}]
YAML

cleanup() {
  for project in "$from_deps" "$to_deps"; do deps "$project" down --volumes >/dev/null || true; done
  for project in "$from_auth" "$to_auth"; do auth "$project" down --volumes >/dev/null || true; done
  rm -rf -- "$fixture"
}
trap cleanup EXIT

recover() {
  python scripts/backup_restore.py "$1" "$2" --dependencies-project "$3" --keycloak-project "$4"
}
refused() {
  local expected=$1
  shift
  local logs
  if logs=$(recover "$@" 2>&1) || [[ $logs != *"$expected"* ]]; then
    printf 'Expected recovery refusal: %s\n%s\n' "$expected" "$logs" >&2
    exit 1
  fi
}
db() {
  local project=$1 user=$2 database=$3 password=$4
  shift 4
  deps "$project" exec -T -e "PGPASSWORD=$password" postgres \
    psql -X -qAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -U "$user" -d "$database" "$@"
}
s3() {
  AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY" AWS_SECRET_ACCESS_KEY="$S3_SECRET_KEY" AWS_SESSION_TOKEN= \
  AWS_DEFAULT_REGION=us-east-1 AWS_EC2_METADATA_DISABLED=true AWS_CONFIG_FILE=/dev/null \
  AWS_SHARED_CREDENTIALS_FILE=/dev/null AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED \
    aws --no-cli-pager --endpoint-url "http://$s3_host" s3api "$@"
}
broker() {
  curl -fsS --max-time 5 --user "$RABBITMQ_USERNAME:$RABBITMQ_PASSWORD" \
    -H 'Content-Type: application/json' "$@" "http://$rabbit_host/api/$rabbit_path"
}
identity_keys() {
  curl -fsS --retry 45 --retry-all-errors --retry-delay 2 --max-time 5 \
    "http://$(auth "$1" port keycloak 8080)/realms/careeros/protocol/openid-connect/certs" \
    | jq -er '[.keys[].kid] | select(length > 0) | sort | join(",")'
}

deps "$from_deps" up -d --wait
auth "$from_auth" up -d --wait keycloak
identity_keys "$from_auth" >"$fixture/key-ids"
s3_host=$(deps "$from_deps" port object-storage 8333)
rabbit_host=$(deps "$from_deps" port rabbitmq 15672)
rabbit_path=queues/careeros/recovery-smoke
broker --retry 10 --retry-all-errors --retry-delay 1 -X PUT -d '{"durable":true,"arguments":{"x-queue-type":"quorum"}}'
rabbit_path=exchanges/careeros/amq.default/publish
broker -X POST -d '{"properties":{"delivery_mode":2},"routing_key":"recovery-smoke","payload":"synthetic event","payload_encoding":"string"}' \
  | jq -e '.routed == true' >/dev/null

printf 'Synthetic artifact for recovery smoke\n' >"$fixture/artifact"
sha=$(sha256sum "$fixture/artifact" | cut -d ' ' -f 1)
s3 put-object --bucket careeros-resumes --key recovery-smoke.txt --body "$fixture/artifact" >/dev/null
db "$from_deps" profile_service careeros_profile "$PROFILE_DB_PASSWORD" \
  -c "CREATE TABLE recovery_smoke (value text); INSERT INTO recovery_smoke VALUES ('synthetic profile');"
db "$from_deps" resume_service careeros_resume "$RESUME_DB_PASSWORD" \
  -c "CREATE TABLE recovery_smoke (object_key text, sha256 text); INSERT INTO recovery_smoke VALUES ('recovery-smoke.txt', '$sha');"

refused 'Stop all containers' backup "$fixture/live" "$from_deps" "$from_auth"
auth "$from_auth" stop --timeout 60
deps "$from_deps" stop --timeout 60
recover backup "$fixture/archive" "$from_deps" "$from_auth"
refused 'already exists' restore "$fixture/archive" "$from_deps" "$from_auth"
cp -a "$fixture/archive" "$fixture/corrupted"
printf 'corruption' >>"$fixture/corrupted/postgres_data.tar.gz"
refused 'Failed integrity check' restore "$fixture/corrupted" "$to_deps" "$to_auth"
recover restore "$fixture/archive" "$to_deps" "$to_auth"

deps "$to_deps" up -d --wait
auth "$to_auth" up -d --wait keycloak
identity_keys "$to_auth" | cmp - "$fixture/key-ids"
test "$(db "$to_deps" profile_service careeros_profile "$PROFILE_DB_PASSWORD" -c 'SELECT value FROM recovery_smoke')" = 'synthetic profile'
if db "$to_deps" profile_service careeros_job "$PROFILE_DB_PASSWORD" -c 'SELECT 1' >"$fixture/denial" 2>&1; then
  printf 'The restored Profile role unexpectedly accessed Job.\n' >&2
  exit 1
fi
grep -qi 'permission denied for database' "$fixture/denial"
IFS='|' read -r object_key checksum < <(db "$to_deps" resume_service careeros_resume "$RESUME_DB_PASSWORD" \
  -c 'SELECT object_key, sha256 FROM recovery_smoke')
s3_host=$(deps "$to_deps" port object-storage 8333)
s3 get-object --bucket careeros-resumes --key "$object_key" "$fixture/restored" >/dev/null
test "$(sha256sum "$fixture/restored" | cut -d ' ' -f 1)" = "$checksum"
cmp "$fixture/artifact" "$fixture/restored"
rabbit_host=$(deps "$to_deps" port rabbitmq 15672)
rabbit_path=queues/careeros/recovery-smoke/get
broker --retry 10 --retry-all-errors --retry-delay 1 -X POST \
  -d '{"count":1,"ackmode":"ack_requeue_true","encoding":"auto"}' \
  | jq -e 'length == 1 and .[0].payload == "synthetic event"' >/dev/null
printf 'Restored owned database rows, artifact bytes, realm keys and a durable broker event.\n'
