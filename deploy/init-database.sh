#!/bin/sh
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v service_password="$LEAFDRAFT_DB_PASSWORD" <<'SQL'
CREATE EXTENSION IF NOT EXISTS vector;
CREATE ROLE leafdraft LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD :'service_password';
ALTER DATABASE leafdraft OWNER TO leafdraft;
SQL
