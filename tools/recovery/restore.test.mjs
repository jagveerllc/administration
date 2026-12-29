// Only run with a designated disposable, local PostgreSQL 17 container.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const { RECOVERY_TEST_CONTAINER: container, MIGRATION_TEST_SCHEMAS: schemas } = process.env
test('dump, restore and reconcile the full operations store with outstanding work', { skip: !container }, t => {
  assert.match(container, /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/)
  const dir = mkdtempSync(join(tmpdir(), 'restore-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const docker = (args, input) => {
    const r = spawnSync('docker', ['exec', '-i', container, ...args], { input, maxBuffer: 4194304 })
    assert.equal(r.status, 0, 'Synthetic database operation failed')
    return r.stdout
  }
  const sql = (db, input) => docker(['psql', '-XqAtw', '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1'], input)
  function create() {
    const db = 'recovery_' + randomBytes(12).toString('hex')
    sql('postgres', 'CREATE DATABASE ' + db)
    t.after(() => sql('postgres', 'DROP DATABASE ' + db))
    return db
  }
  const source = create()
  const restore = create()
  if (schemas) {
    sql(source, readFileSync(join(schemas, 'target.sql'), 'utf8').replace(/^\uFEFF/, ''))
  } else {
    // The CI service publishes this disposable database on loopback.
    const port = process.env.RECOVERY_TEST_PORT ?? '5432'
    const host = process.env.RECOVERY_TEST_HOST ?? '127.0.0.1'
    const password = process.env.RECOVERY_TEST_PASSWORD ?? 'ephemeral'
    assert.ok(/^\d{1,5}$/.test(port) && /^[a-zA-Z0-9.-]+$/.test(host) && !/[;\r\n]/.test(password))
    const r = spawnSync('dotnet', ['Administration.Api.dll', 'migrate'], {
      cwd: new URL('../../backend/Administration.Api/bin/Release/net10.0/', import.meta.url),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, DOTNET_ROOT: process.env.DOTNET_ROOT,
        ASPNETCORE_ENVIRONMENT: 'Development', Administration__Authority: 'https://issuer.example.test',
        Administration__SourceUrl: 'https://source.example.test/project',
        ConnectionStrings__Database: 'Host=' + host + ';Port=' + port + ';Database=' + source + ';Username=postgres;Password=' + password }
    })
    assert.equal(r.status, 0, 'Migration on isolated test database failed')
  }

  writeFileSync(join(dir, 'psql'), '#!/bin/sh\nexec docker exec -i ' + container +
    ' psql -U postgres -d "$PGSERVICE" "$@"\n', { mode: 0o700 })
  const file = join(dir, 'evidence')
  const check = (service, args, ok) => {
    const r = spawnSync(process.execPath, [join(import.meta.dirname, 'verify.mjs'), ...args], {
      encoding: 'utf8', env: { ...process.env, PATH: dir + ':' + process.env.PATH, PGSERVICE: service }
    })
    assert.equal(r.status, ok ? 0 : 1, r.stderr)
    assert.doesNotMatch(r.stderr + r.stdout, /private-test-value|email@example|postgres:/)
    if (!ok) assert.match(r.stderr, /^Recovery check failed/)
    return r.stdout.trim()
  }
  sql(source, `
    INSERT INTO "Cases" ("Id","Instance","Kind","Reference","Contact","Representative","Revision",
       "ReceivedAt","Status","Priority","Held","Verified","Appealed")
    VALUES (gen_random_uuid(),'sample','item','ref','email@example.test',false,2,now(),'open','urgent',true,true,true);
    INSERT INTO "Entries" SELECT gen_random_uuid(),"Id",2,'fingerprint','staff',true,'appeal','staff','private-test-value',now() FROM "Cases";
    INSERT INTO "Clocks" SELECT gen_random_uuid(),'urgent',now(),NULL,NULL,1,"Id" FROM "Cases";
    INSERT INTO "Commands" VALUES (gen_random_uuid(),'staff','sample','items','hide','item','2','digest','reason',now());
    INSERT INTO "Notices" SELECT gen_random_uuid(),"Id",2,'sample','urgent',now(),NULL,NULL FROM "Cases";
    INSERT INTO "Duplicates" SELECT gen_random_uuid(),"Id",'fingerprint' FROM "Cases";
    INSERT INTO "Heads" VALUES ('sample',gen_random_uuid(),1,0);
    INSERT INTO "Decisions" SELECT 'sample',1,"Id",'item','one','v1',true,false,now() FROM "Cases";
    INSERT INTO "Copies" SELECT gen_random_uuid(),"Id",now(),'{"text":"private-test-value"}' FROM "Cases";
    INSERT INTO "Reads" SELECT gen_random_uuid(),now(),'staff','sample','items' FROM generate_series(1,2050);`)
  const pin = check(source, ['capture', file], true)
  assert.match(pin, /^[a-f0-9]{64}$/)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const evidence = readFileSync(file, 'utf8')
  assert.doesNotMatch(evidence, /private-test-value|email@example/)
  const m = JSON.parse(evidence)
  assert.equal(Object.keys(m.tables).length, 11)
  assert.equal(m.tables.Reads.count, '2050')
  for (const key of ['holds','openClocks','pendingNotices','pendingCommands','pendingFeeds']) assert.equal(m[key], '1')
  check(source, ['capture', file], false)
  const verify = ['verify', file, pin]
  check(restore, verify, false)
  const dump = docker(['pg_dump', '-Fc', '--no-owner', '--no-privileges', '-U', 'postgres', '-d', source])
  docker(['pg_restore', '--exit-on-error', '--no-owner', '--no-privileges', '-U', 'postgres', '-d', restore], dump)
  check(restore, verify, true)
  check(restore, ['verify', file, '0'.repeat(64)], false)
  chmodSync(file, 0o644)
  check(restore, verify, false)
  chmodSync(file, 0o600)
  check('invalid service', verify, false)
  for (const [change, revert] of [
    ['UPDATE "Entries" SET "Message"=\'replaced\'', 'UPDATE "Entries" SET "Message"=\'private-test-value\''],
    ['UPDATE "Copies" SET "Content"=\'{}\'', 'UPDATE "Copies" SET "Content"=\'{"text":"private-test-value"}\''],
    ['UPDATE "Heads" SET "Acknowledged"=1', 'UPDATE "Heads" SET "Acknowledged"=0'],
    ['UPDATE "Notices" SET "DeliveredAt"=now()', 'UPDATE "Notices" SET "DeliveredAt"=NULL'],
    ['UPDATE "Cases" SET "Held"=false', 'UPDATE "Cases" SET "Held"=true'],
    ['ALTER TABLE "Cases" ADD CONSTRAINT positive_revision CHECK ("Revision">0) NOT VALID',
      'ALTER TABLE "Cases" DROP CONSTRAINT positive_revision'],
    ['CREATE RULE ignored AS ON DELETE TO "Reads" DO INSTEAD NOTHING', 'DROP RULE ignored ON "Reads"'],
    ['ALTER TABLE "Commands" ENABLE ROW LEVEL SECURITY', 'ALTER TABLE "Commands" DISABLE ROW LEVEL SECURITY']
  ]) {
    sql(restore, change)
    check(restore, verify, false)
    sql(restore, revert)
  }
  check(restore, verify, true)
  sql(restore, 'DROP INDEX "IX_Clocks_DueAt"')
  check(restore, verify, false)
  check(restore, ['capture', join(dir,'drift')], false)
})
