#!/bin/bash
# Apply Prisma migration SQL in order (equivalent of `prisma migrate deploy`, used because the
# Prisma schema-engine binary host is not reachable from this isolated QA environment).
set -e
DB=$1
M=~/qa/repo/backend/prisma/migrations
psql -h localhost -U postgres -d $DB -v ON_ERROR_STOP=1 -q <<'SQL'
CREATE TABLE IF NOT EXISTS "_prisma_migrations" ("id" VARCHAR(36) PRIMARY KEY NOT NULL,"checksum" VARCHAR(64) NOT NULL,"finished_at" TIMESTAMPTZ,"migration_name" VARCHAR(255) NOT NULL,"logs" TEXT,"rolled_back_at" TIMESTAMPTZ,"started_at" TIMESTAMPTZ NOT NULL DEFAULT now(),"applied_steps_count" INTEGER NOT NULL DEFAULT 0);
SQL
for d in $(ls -d $M/*/ | sort); do
  name=$(basename $d)
  done_=$(psql -h localhost -U postgres -d $DB -tAc "select count(*) from _prisma_migrations where migration_name='$name'")
  [ "$done_" != "0" ] && continue
  sum=$(sha256sum $d/migration.sql | cut -d' ' -f1)
  psql -h localhost -U postgres -d $DB -v ON_ERROR_STOP=1 -q -1 -f $d/migration.sql > /dev/null
  psql -h localhost -U postgres -d $DB -qc "insert into _prisma_migrations(id,checksum,finished_at,migration_name,applied_steps_count) values (gen_random_uuid(),'$sum',now(),'$name',1)"
  echo "applied $name"
done
