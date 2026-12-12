#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
umask 077
touch .env

for key in POSTGRES_PASSWORD API_DB_PASSWORD WORKER_DB_PASSWORD; do
  if ! grep -Eq "^${key}=.+$" .env; then
    value=$(openssl rand -hex 24)
    printf '\n%s=%s\n' "$key" "$value" >> .env
  fi
done

exec docker compose up --build "$@"
