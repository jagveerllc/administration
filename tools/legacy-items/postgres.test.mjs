// Integration only. Use an isolated, disposable postgres container with no attached volumes.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { MIGRATION_TEST_CONTAINER: container, MIGRATION_TEST_SCHEMAS: schemaDir } = process.env

for (const [sourceFile, pin] of [['source','20261226185613_UrgentReports'],
  ['source-current','20261229071353_StaffReviewProvenance'],
  ['source-creators','20261229100200_CreatorSettlement'],
  ['source-remedies','20261229103000_CreatorRemedies'],
  ['source-support','20261229104500_MarketplaceSupport']])
test('migrate empty and populated queues and reject PostgreSQL drift from ' + pin, {
  skip: !container && !schemaDir
}, t => {
  assert.match(container, /^[A-Za-z0-9_-]+$/)
  const dir = mkdtempSync(join(tmpdir(), 'legacy-item-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const sourceDatabase = 'source_' + randomBytes(8).toString('hex')
  const targetDatabase = 'target_' + randomBytes(8).toString('hex')
  const scope = { sourceDatabase, targetDatabase, product: 'example', instance: 'example-1', kinds: ['post'],
    profiles: 'retain-accounts', reviewerCandidates: ['sub-reviewer'] }
  const saveScope = overrides => writeFileSync(join(dir, 'scope'), JSON.stringify({ ...scope, ...overrides }))
  const sql = (db, input) => {
    const run = spawnSync('docker', ['exec', '-i', container, 'psql', '-XqAtw', '-U', 'postgres', '-d', db,
      '-v', 'ON_ERROR_STOP=1'], { input, encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    return run.stdout.trim()
  }
  for (const [file, db] of [[sourceFile, sourceDatabase], ['target', targetDatabase]]) {
    sql('postgres', 'CREATE DATABASE ' + db)
    // Only clean up a random database once this invocation successfully created it.
    t.after(() => sql('postgres', 'DROP DATABASE ' + db))
    sql(db, readFileSync(join(schemaDir, file + '.sql'), 'utf8').replace(/^\uFEFF/, ''))
  }
  // Select only databases this test just created, independent of any local psql settings.
  writeFileSync(join(dir, 'psql'), '#!/bin/sh\nexec docker exec -i ' + container +
    ' psql -U postgres -d "$PGSERVICE" "$@"\n', { mode: 0o700 })
  writeFileSync(join(dir, 'key'), randomBytes(32), { mode: 0o600 })
  const run = (mode, transfer, digest, expectError = false) => {
    const args = [join(import.meta.dirname, 'migrate.mjs'), mode, 'scope', 'key', transfer]
    if (digest !== undefined) args.push(digest)
    const result = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8',
      env: { ...process.env, PATH: dir + ':' + process.env.PATH,
        PGSERVICE: mode === 'export' ? sourceDatabase : mode === 'verify' ? '' : targetDatabase } })
    assert.equal(result.status, expectError ? 1 : 0, result.stderr)
    if (expectError) {
      assert.equal(result.stdout, '')
      assert.doesNotMatch(result.stderr, /Review 'safe'|sub-author|sub-reporter|new evidence/)
    } else return JSON.parse(result.stdout)
  }
  saveScope({ product: 'empty', instance: 'empty', reviewerCandidates: [] })
  const empty = run('export', 'empty')
  assert.equal(empty.cases, 0)
  run('rehearse', 'empty')
  run('apply', 'empty', empty.digest)
  run('apply', 'empty', empty.digest)
  sql(sourceDatabase, readFileSync(join(import.meta.dirname, 'fixture.sql'), 'utf8'))
  saveScope({ kinds: ['unsupported'] })
  run('export', 'bad-scope', undefined, true)
  saveScope({ reviewerCandidates: ['sub-reporter'] })
  run('export', 'conflict', undefined, true)
  saveScope({})
  const manifest = run('export', 'transfer')
  assert.equal(manifest.source, pin)
  assert.equal(manifest.receipt, undefined)
  assert.equal(manifest.sourceCopies, 1)
  assert.equal(manifest.sourceImages, 1)
  assert.equal(manifest.held, 3)
  assert.equal(manifest.pendingAppeals, 1)
  assert.equal(manifest.cases, 4)
  assert.equal(manifest.hidden, 3)
  assert.equal(manifest.decisions, 5)
  assert.equal(manifest.appeals, 1)
  assert.equal(manifest.temporary, 1)
  assert.equal(manifest.grants, 0)
  const file = readFileSync(join(dir, 'transfer'))
  assert.equal(file.includes('sub-author'), false)
  file[45] ^= 1
  writeFileSync(join(dir, 'damaged'), file)
  run('verify', 'damaged', undefined, true)
  saveScope({ instance: 'different' })
  run('verify', 'transfer', undefined, true)
  saveScope({})
  assert.equal(run('verify', 'transfer').digest, manifest.digest)
  run('apply', 'transfer', '0'.repeat(64), true)
  run('export', 'transfer', undefined, true)
  writeFileSync(join(dir, 'key'), randomBytes(32), { mode: 0o600, flag: 'a' })
  run('verify', 'transfer', undefined, true)
  writeFileSync(join(dir, 'key'), readFileSync(join(dir, 'key')).subarray(0, 32))
  assert.equal(run('rehearse', 'transfer').receipt, undefined)
  assert.equal(sql(targetDatabase, 'SELECT count(*) FROM "Cases"'), '0')
  const applied = run('apply', 'transfer', manifest.digest)
  assert.deepEqual(applied.receipt, { Product: 'example', Instance: 'example-1', Digest: manifest.digest,
    SourceRevision: 'f36bef59bd8562c8a5df5fdae692c89f9675723b13132beab473ea9e997cb4df' })
  assert.deepEqual(run('apply', 'transfer', manifest.digest).receipt, applied.receipt)
  const check = (query, expected) => assert.equal(sql(targetDatabase, query), expected)
  check('SELECT count(*) FROM "Cases"', '4')
  check('SELECT count(*) FROM "Notices"', '0')
  check('SELECT count(*) FROM "Cases" WHERE "Held"', '3')
  check(`SELECT count(*) FROM "Entries" WHERE "Message" LIKE '%private sample%' OR
           "Message" LIKE '%private-token%' OR "Message" LIKE '%synthetic evidence%'`, '0')
  check(`SELECT count(*) FROM "Clocks" k JOIN "Cases" c ON k."CaseId"=c."Id"
         WHERE c."Status"='appealed' AND k."ClosedAt" IS NULL AND k."Category"='appeal'`, '1')
  check(`SELECT count(*) FROM "Clocks" k JOIN "Cases" c ON k."CaseId"=c."Id"
         WHERE c."Status"='appealed' AND k."ClosedAt" IS NULL AND k."Category"<>'appeal'`, '0')
  assert.equal(sql(sourceDatabase, 'SELECT count(*) FROM "ReportImages"'), '1')
  check('SELECT count(*) FROM "Cases" WHERE "Restriction"', '2')
  check(`SELECT "Position","Acknowledged" FROM "Heads" WHERE "Instance"='example-1'`, '5|0')
  check('SELECT "Position","ItemId","Version","Hidden","Temporary" FROM "Decisions" ORDER BY "Position"',
    '1|00000000-0000-0000-0000-000000000001|V1|t|f\n2|00000000-0000-0000-0000-000000000002|V1|t|f\n3|00000000-0000-0000-0000-000000000003|V3|t|t\n4|00000000-0000-0000-0000-000000000004|V4|t|f\n5|00000000-0000-0000-0000-000000000002|V2|f|f')
  check(`SELECT "Owner","Status","Priority","DueAt" FROM "Cases" WHERE "ItemId"='00000000-0000-0000-0000-000000000003'`,
    'workspace/ws_00000000000000000000000002|new|urgent|2026-01-02 00:00:00+00')
  check(`SELECT "Owner","Status","DecidedBy","DueAt" FROM "Cases" WHERE "ItemId"='00000000-0000-0000-0000-000000000004'`,
    'sub-author|appealed|sub-moderator|2026-01-05 00:00:00+00')
  check(`SELECT count(*) FROM "Entries" WHERE "Message" LIKE '%9007199254740997%' AND "Audience"='internal'`, '1')
  check(`SELECT count(*) FROM "Entries" WHERE "Message"='Review ''safe'' text' AND "Audience"='owner'`, '1')
  sql(targetDatabase, 'ALTER TABLE "Cases" ADD COLUMN "Unexpected" text')
  run('apply', 'transfer', manifest.digest, true)
  sql(targetDatabase, 'ALTER TABLE "Cases" DROP COLUMN "Unexpected"')
  sql(targetDatabase, `UPDATE "Decisions" SET "Hidden"=false WHERE "Position"=1`)
  run('apply', 'transfer', manifest.digest, true)
  check('SELECT "Hidden" FROM "Decisions" WHERE "Position"=1', 'f')
  sql(sourceDatabase, `UPDATE "ReportCases" SET "Hidden"=false WHERE "ItemId"='00000000-0000-0000-0000-000000000001'`)
  run('export', 'mismatch', undefined, true)
  sql(sourceDatabase, `UPDATE "ReportCases" SET "Hidden"=true WHERE "ItemId"='00000000-0000-0000-0000-000000000001'`)
  sql(sourceDatabase, 'ALTER TABLE "ReportCases" ADD COLUMN "NewCategory" text')
  run('export', 'source-drift', undefined, true)
  sql(sourceDatabase, 'ALTER TABLE "ReportCases" DROP COLUMN "NewCategory"')
  sql(sourceDatabase, `DELETE FROM "__EFMigrationsHistory" WHERE "MigrationId"='20261223061551_ActivityByActor'`)
  run('export', 'missing-migration', undefined, true)
})
