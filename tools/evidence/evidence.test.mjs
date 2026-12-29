import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { approve, hash, initial, policy, requestFor } from './approvals.mjs'
import { vault, writePrivate } from './vault.mjs'

const at = Date.parse('2027-01-01T00:00:00Z')
const day = 86400000
const reviewAt = new Date(at + day).toISOString()
const hostile = Buffer.from('<script>alert("sample")</script>\n\x1b[31m%%\u202e' + 'x'.repeat(4096))
function fixture(t) {
  t.mock.timers.enable({ apis: ['Date'], now: at })
  const dir = mkdtempSync(join(tmpdir(), 'evidence-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const file = name => join(dir, name)
  const paths = { storage: file('blobs'), ledger: file('ledger'), receipts: file('receipts'), key: file('master') }
  for (const path of [paths.storage, paths.ledger, paths.receipts]) mkdirSync(path, { mode: 0o700 })
  writePrivate(paths.key, randomBytes(32))
  const scope = { instance: 'ayrport', caseId: randomUUID(), evidenceId: randomUUID(), sourceRef: 'work_101' }
  writePrivate(file('case'), JSON.stringify(scope))
  writePrivate(file('text'), hostile)
  const actors = ['custodian','reviewer','legal'].map(role => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    writePrivate(file(role), privateKey.export({ type: 'pkcs8', format: 'pem' }))
    return { id: role, role, publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') }
  })
  const doc = { instance: scope.instance, actors }
  writePrivate(file('policy'), JSON.stringify(doc))
  const rules = policy(doc)
  const service = vault(paths, scope, rules)
  const statement = (action, basis = 'ticket-1', parameters = {}) => requestFor(scope, rules,
    service.status().head, action, basis, parameters)
  const sign = (request, actor) => approve(request, rules, actor, readFileSync(file(actor)))
  const signatures = request => ['custodian', ['dispose', 'renew', 'release'].includes(request.action) ?
    'legal' : 'reviewer'].map(actor => sign(request, actor))
  const execute = request => service.execute(request, signatures(request),
    request.action === 'seal' ? file('text') : undefined, true)
  const seal = (kind = 'text') => execute(statement('seal', 'intake-1', { contentHash: hash(hostile), kind, reviewAt }))
  return { paths, scope, file, service, statement, execute, seal, signatures, doc, rules }
}

test('preview is clipped, quoted, inert, ledgered first and excluded from the archive index', t => {
  const { paths, service, statement, execute, seal } = fixture(t)
  assert.equal(service.status().head, initial)
  seal()
  const { result, head } = execute(statement('preview'))
  assert.ok(result.clipped)
  assert.doesNotMatch(result.line, /[<>\x1b\r\n\u202e]/)
  assert.equal(JSON.parse(result.line), hostile.toString('utf8').slice(0, 4096))
  assert.equal(service.status().history.at(-1).action, 'preview')
  assert.equal(service.status().head, head)
  assert.doesNotMatch(JSON.stringify(service.status()), /script|sample/)
  for (const dir of [paths.storage, paths.ledger, paths.receipts])
    for (const name of readdirSync(dir)) assert.equal(readFileSync(join(dir, name)).includes('sample'), false)
})

test('different case, signature reuse, wrong roles, stale head and expired approvals all fail', t => {
  const { doc, scope, service, statement, execute, seal, signatures } = fixture(t)
  seal()
  const request = statement('preview')
  const signed = signatures(request)
  assert.throws(() => service.execute(request, [signed[0], signed[0]]))
  assert.throws(() => service.execute({ ...request, basis: 'elsewhere' }, signed))
  const other = { ...request, scope: { ...scope, caseId: randomUUID() } }
  assert.throws(() => service.execute(other, signatures(other), undefined, true))
  assert.throws(() => service.execute(request, signatures(statement('hold'))))
  execute(request)
  assert.throws(() => service.execute(request, signed, undefined, true))
  const expired = statement('preview')
  const old = signatures(expired)
  t.mock.timers.tick(15 * 60_000)
  assert.throws(() => service.execute(expired, old))
  assert.equal(service.status().denials.length, 6)
  doc.actors[2].publicKey = doc.actors[0].publicKey
  assert.throws(() => policy(doc))
})

test('holds survive restore, expiry and source loss. Disposal requires legal release of every hold', t => {
  const { paths, scope, file, service, statement, execute, seal, rules } = fixture(t)
  seal()
  const archive = readdirSync(paths.storage).map(name => [name, readFileSync(join(paths.storage, name))])
  execute(statement('hold', 'order-1'))
  execute(statement('hold', 'order-2'))
  rmSync(file('text'))
  t.mock.timers.tick(day)
  assert.equal(service.status().reviewDue, true)
  assert.throws(() => execute(statement('preview')))
  assert.throws(() => execute(statement('dispose')))
  execute(statement('release', 'authority-1', { hold: 'order-1' }))
  assert.deepEqual(vault(paths, scope, rules).status().holds, ['order-2'])
  assert.throws(() => execute(statement('dispose')))
  execute(statement('release', 'authority-2', { hold: 'order-2' }))
  execute(statement('renew', 'review', { reviewAt: new Date(at + 2 * day).toISOString() }))
  assert.equal(service.status().reviewDue, false)
  execute(statement('preview'))
  assert.throws(() => execute(statement('dispose')))
  t.mock.timers.tick(day)
  execute(statement('dispose'))
  assert.equal(readdirSync(paths.storage).length, 0)
  for (const [name, data] of archive) writePrivate(join(paths.storage, name), data)
  assert.equal(vault(paths, scope, rules).status().disposed, true)
  assert.throws(() => execute(statement('preview')))
  assert.throws(() => seal())
})

test('opaque content cannot be previewed. Tampered payloads and journal entries stop access', t => {
  const { paths, service, statement, execute, seal } = fixture(t)
  seal('opaque')
  assert.throws(() => execute(statement('preview')))
  const event = join(paths.ledger, readdirSync(paths.ledger).find(n => n.includes('event-')))
  const bad = readFileSync(event)
  bad[39] ^= 1
  writeFileSync(event, bad)
  assert.throws(() => service.status())
})

test('substitution and corruption cannot release a preview', t => {
  const { paths, service, statement, execute, seal, file } = fixture(t)
  writeFileSync(file('text'), 'changed')
  assert.throws(() => seal())
  writeFileSync(file('text'), hostile)
  seal()
  const path = join(paths.storage, readdirSync(paths.storage).find(n => n.endsWith('.sealed')))
  const bad = readFileSync(path)
  bad[99] ^= 1
  writeFileSync(path, bad)
  assert.throws(() => execute(statement('preview')))
  assert.equal(service.status().history.length, 1)
})

test('CLI binds the private files to the exact request and refuses redirected preview', t => {
  const { paths, file } = fixture(t)
  const cli = (mode, ...args) => spawnSync(process.execPath,
    [join(import.meta.dirname, 'evidence.mjs'), mode, file('policy'), ...args], { encoding: 'utf8',
      env: { EVIDENCE_MASTER_KEY: paths.key, EVIDENCE_STORE: paths.storage, EVIDENCE_LEDGER: paths.ledger, EVIDENCE_RECEIPTS: paths.receipts } })
  const checked = (...args) => {
    const result = cli(...args)
    assert.equal(result.status, 0, result.stderr)
    return result.stdout
  }
  const approvals = tag => ['custodian', 'reviewer'].map(actor => {
    const sig = file(tag + '-' + actor)
    checked('sign', file(tag), actor, file(actor), sig)
    return sig
  })
  t.mock.timers.reset()
  const date = new Date(new Date().getTime() + day).toISOString()
  checked('prepare', file('case'), file('one'), 'initial', 'seal', 'ticket', 'text', date, file('text'))
  const { head } = JSON.parse(checked('execute', file('case'), file('one'), ...approvals('one'), file('text')))
  checked('prepare', file('case'), file('two'), head, 'preview', 'review')
  const result = cli('execute', file('case'), file('two'), ...approvals('two'))
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /private-terminal-required/)
  const status = checked('status', file('case'))
  assert.doesNotMatch(status, /sample/)
  assert.equal(JSON.parse(status).denials.length, 1)
})

test('independent receipts prevent reverting a hold with an older ledger backup', t => {
  const { paths, service, statement, execute, seal } = fixture(t)
  seal()
  execute(statement('hold', 'preserve-1'))
  const latest = readdirSync(paths.ledger).filter(n => n.includes('event-')).sort().at(-1)
  rmSync(join(paths.ledger, latest))
  assert.throws(() => service.status(), /receipt-count-mismatch/)
})
