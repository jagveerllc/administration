-- Check the complete release chain and the actual columns and constraints used by this adapter.
-- pg_catalog metadata is sufficient. No elevated access or schema installation is required.
SELECT jsonb_build_object(
  'history', (SELECT jsonb_agg("MigrationId" ORDER BY "MigrationId" COLLATE "C")
              FROM public."__EFMigrationsHistory"),
  'tables', jsonb_object_agg(t.relname, jsonb_build_object(
    'columns', (SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) ||
                         CASE WHEN a.attnotnull THEN '!' ELSE '?' END, ', ' ORDER BY a.attname COLLATE "C")
                FROM pg_attribute a WHERE a.attrelid=t.oid AND a.attnum>0 AND NOT a.attisdropped),
    'keys', (SELECT jsonb_agg(pg_get_constraintdef(k.oid) ORDER BY k.conname COLLATE "C")
             FROM pg_constraint k WHERE k.conrelid=t.oid AND k.contype IN ('p','u','f'))
  )))
FROM pg_class t JOIN pg_namespace n ON t.relnamespace=n.oid
WHERE n.nspname='public' AND t.relkind='r' AND t.relname IN (@TABLES@)
