#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { target, targetMatches } from '../legacy-items/schemas.mjs'

const tables = ['Cases', 'Clocks', 'Commands', 'Copies', 'Decisions', 'Duplicates', 'Entries',
  'Heads', 'Notices', 'Reads', '__EFMigrationsHistory']
const schema = readFileSync(new URL('schema.sql', import.meta.url), 'utf8')
// From schema.sql on an empty, fully migrated PostgreSQL 17 database with search_path=pg_catalog.
const expected = 'fc7f165e97ba3e467fbbbd95275deb1629a85da658a6abc2e1a1174d4fcb6b85'
const digest = data => createHash('sha256').update(data).digest('hex')
const hash = expression => `encode(sha256(convert_to(${expression},'UTF8')),'hex')`
const check = condition => { if (!condition) throw Error() }

// Canonicalize values in one read-only snapshot. Hash blocks before aggregating so
// a large journal doesn't require a single concatenation of all rows or hashes.
const summarize = table => `
WITH hashes AS (
  SELECT ${hash('to_jsonb(t)::text')} AS h FROM public."${table}" t
), numbered AS (
  SELECT h, (row_number() OVER (ORDER BY h COLLATE "C")-1)/1024 AS block FROM hashes
), blocks AS (
  SELECT block, count(*) AS n, ${hash(`string_agg(h, '' ORDER BY h COLLATE "C")`)} AS h
  FROM numbered GROUP BY block
)
SELECT coalesce(sum(n),0), ${hash(`coalesce(string_agg(h,'' ORDER BY block),'')`)} FROM blocks;`

function snapshot() {
  check(/^[a-zA-Z0-9_-]{1,100}$/.test(process.env.PGSERVICE ?? ''))
  const sql = `
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL row_security = off;
SET LOCAL timezone = 'UTC';
SET LOCAL datestyle = 'ISO, YMD';
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '5min';
SELECT current_setting('server_version_num')::integer/10000=17 AND
  current_setting('server_encoding')='UTF8' AND ${targetMatches}
  AND ${hash('(' + schema + ')')}='${expected}'
  AND NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','v','m','f','p','S') AND
      (c.relkind<>'r' OR c.relpersistence<>'p' OR c.relrowsecurity OR c.relhassubclass
       OR EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid=c.oid AND NOT k.convalidated)
       OR EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid=c.oid AND (NOT i.indisvalid OR NOT i.indisready))
       OR EXISTS (SELECT 1 FROM pg_rewrite r WHERE r.ev_class=c.oid)
       OR EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid=c.oid AND
                 (NOT t.tgisinternal OR t.tgenabled<>'O'))));
${tables.map(summarize).join('\n')}
SELECT (SELECT count(*) FROM public."Cases" WHERE "Held"),
       (SELECT count(*) FROM public."Clocks" WHERE "ClosedAt" IS NULL),
       (SELECT count(*) FROM public."Notices" WHERE "DeliveredAt" IS NULL),
       (SELECT count(*) FROM public."Commands" WHERE "CompletedAt" IS NULL),
       (SELECT count(*) FROM public."Heads" WHERE "Acknowledged" < "Position");
COMMIT;`
  const result = spawnSync('psql', ['-XqAtw', '-v', 'ON_ERROR_STOP=1'], {
    input: sql, encoding: 'utf8', maxBuffer: 16384, timeout: 600000
  })
  check(result.status === 0 && !result.error)
  const lines = result.stdout.trim().split('\n')
  check(lines.length === tables.length + 2 && lines.shift() === 't')
  const summaries = {}
  for (const table of tables) {
    const line = lines.shift()
    check(/^\d+\|[a-f0-9]{64}$/.test(line))
    const [count, sha256] = line.split('|')
    summaries[table] = { count, sha256 }
  }
  const counters = lines.shift()
  check(/^\d+(?:\|\d+){4}$/.test(counters))
  const [holds, openClocks, pendingNotices, pendingCommands, pendingFeeds] = counters.split('|')
  return JSON.stringify({ format: 'administration-recovery-v1', migration: target, schema: expected,
    tables: summaries, holds, openClocks, pendingNotices, pendingCommands, pendingFeeds }, null, 2) + '\n'
}

try {
  const [mode, path, pin, ...extra] = process.argv.slice(2)
  check(path && !extra.length)
  if (mode === 'capture' && pin === undefined) {
    const data = snapshot()
    writeFileSync(path, data, { flag: 'wx', mode: 0o600 })
    console.log(digest(data))
  } else {
    check(mode === 'verify' && /^[a-f0-9]{64}$/.test(pin ?? ''))
    const stats = lstatSync(path)
    check(stats.isFile() && stats.size <= 16384 && (stats.mode & 0o077) === 0)
    const saved = readFileSync(path)
    check(digest(saved) === pin)
    check(Buffer.from(snapshot()).equals(saved))
    console.log('Administration restore matches the reference snapshot.')
  }
} catch {
  // SQL errors can contain entire rows. Keep both command output and exceptions private.
  console.error('Recovery check failed. Check arguments, private files, service, schema and snapshot agreement.')
  process.exitCode = 1
}
