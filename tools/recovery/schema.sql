-- A dedicated public schema on PostgreSQL 17. Include each index definition and
-- constraint in addition to the migration adapter's column and history checks.
WITH relations AS (
  SELECT c.oid, c.relname
  FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
  WHERE n.nspname='public' AND c.relkind IN ('r','v','m','f','p','S')
), shape AS (
  SELECT r.relname,
    (SELECT jsonb_agg(jsonb_build_array(a.attname,format_type(a.atttypid,a.atttypmod),
             a.attnotnull,a.attidentity,a.attgenerated,a.atthasdef,co.collname)
             ORDER BY a.attname COLLATE "C")
       FROM pg_attribute a LEFT JOIN pg_collation co ON a.attcollation=co.oid
      WHERE a.attrelid=r.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns,
    (SELECT jsonb_agg(pg_get_constraintdef(k.oid) ORDER BY k.conname COLLATE "C")
       FROM pg_constraint k WHERE k.conrelid=r.oid AND k.convalidated) AS constraints,
    (SELECT jsonb_agg(pg_get_indexdef(i.indexrelid) ORDER BY pg_get_indexdef(i.indexrelid) COLLATE "C")
       FROM pg_index i WHERE i.indrelid=r.oid AND i.indisvalid AND i.indisready) AS indexes
  FROM relations r
)
SELECT jsonb_agg(to_jsonb(shape) ORDER BY relname COLLATE "C")::text FROM shape
