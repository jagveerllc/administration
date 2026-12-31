#!/usr/bin/env bash
# Checks a running compose stack with both sites: what each port answers, and what it must not.
#   docker compose --profile support up -d && scripts/compose-smoke.sh
set -euo pipefail

console=http://127.0.0.1:5290 support=http://127.0.0.1:5291 internal=http://127.0.0.1:5292
failed=0

# expect <status> <address>
expect() {
  local status
  status=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$2") || true
  if [[ "$status" == "$1" ]]; then
    echo "ok     $1 $2"
  else
    echo "FAILED $2 answered $status, not $1" >&2
    failed=1
  fi
}

for _ in $(seq 60); do
  if curl -fs -o /dev/null --max-time 5 "$internal/health/ready" && curl -fs -o /dev/null --max-time 5 "$support/health/live"; then
    break
  fi
  sleep 1
done

expect 200 "$internal/health/ready"
for site in "$console" "$support"; do
  expect 200 "$site/health/live"
  expect 200 "$site/"
  # The licenses of its npm dependencies and fonts (NOTICE).
  expect 200 "$site/3rdpartylicenses.txt"
  expect 200 "$site/fonts/licenses/inter/LICENSE"
  # Only the private port has these.
  expect 404 "$site/health/ready"
  expect 404 "$site/internal/support/v1/north/decisions?after=0"
done
expect 401 "$console/api/instances"
expect 404 "$support/api/instances"
expect 404 "$support/api/cases"
expect 404 "$internal/"
expect 404 "$internal/api/cases"
if [[ "$(curl -s --max-time 10 "$support/")" == *mailto:help@example.org* ]]; then
  echo "ok     the support page has the fallback address"
else
  echo "FAILED the support page has no fallback address" >&2
  failed=1
fi
exit "$failed"
