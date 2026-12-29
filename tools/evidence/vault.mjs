import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync,
  readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, sep } from 'node:path'
import { authorize, check, digest, hash, initial, Refused, validate, validateScope } from './approvals.mjs'

const maxEvidence = 16 * 1024 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })

export function readPrivate(path, limit = 65536) {
  const stats = lstatSync(path)
  check(stats.isFile() && stats.uid === process.getuid() && (stats.mode & 0o077) === 0 &&
    stats.size <= limit && stats.nlink === 1, 'unsafe-private-file')
  return readFileSync(path)
}
export function writePrivate(path, bytes) {
  writeFileSync(path, bytes, { mode: 0o600, flag: 'wx', flush: true })
}

export function readEvidence(path, kind) {
  const bytes = readPrivate(path, kind === 'text' ? 65536 : maxEvidence)
  check(bytes.length > 0, 'empty-file')
  if (kind === 'text') {
    const text = decoder.decode(bytes)
    check(!text.includes('\0'), 'invalid-text')
  }
  return bytes
}

// A single inert, quoted line, including escapes for control, bidirectional, HTML and non-ASCII text.
function preview(bytes) {
  const text = decoder.decode(bytes)
  return { clipped: text.length > 4096, line: JSON.stringify(text.slice(0, 4096))
    .replace(/[<>&\x7f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) }
}

function directory(path) {
  const stats = lstatSync(path)
  check(isAbsolute(path) && realpathSync(path) === path && stats.isDirectory() &&
    stats.uid === process.getuid() && (stats.mode & 0o077) === 0, 'unsafe-directory')
  return path
}

function flush(path) {
  const fd = openSync(path, 'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

function encrypt(key, purpose, bytes) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from(purpose))
  const payload = Buffer.concat([cipher.update(bytes), cipher.final()])
  return Buffer.concat([nonce, cipher.getAuthTag(), payload])
}

function decrypt(key, purpose, bytes) {
  check(bytes.length > 28)
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  decipher.setAAD(Buffer.from(purpose))
  decipher.setAuthTag(bytes.subarray(12, 28))
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()])
}

function next(state, request) {
  const { action, parameters, basis } = request
  check(!state.disposed && request.head === state.head, 'stale-or-disposed')
  const expired = Date.parse(state.reviewAt) <= Date.now()
  const holds = state.holds
  if (action === 'seal') {
    check(state.head === initial && state.kind === null, 'already-sealed')
    return { kind: parameters.kind, holds, reviewAt: parameters.reviewAt, disposed: false }
  }
  check(state.head !== initial, 'unknown-record')
  const result = { kind: state.kind, reviewAt: state.reviewAt, holds, disposed: false }
  switch (action) {
    case 'preview':
      check(state.kind === 'text' && !expired, 'preview-denied')
      break
    case 'hold':
      check(!holds.includes(basis) && holds.length < 100, 'hold-conflict')
      result.holds = [...holds, basis]
      break
    case 'release':
      check(holds.includes(parameters.hold), 'unknown-hold')
      result.holds = holds.filter(h => h !== parameters.hold)
      break
    case 'renew':
      check(Date.parse(parameters.reviewAt) > Date.parse(state.reviewAt), 'shortened-retention')
      result.reviewAt = parameters.reviewAt
      break
    case 'dispose':
      check(expired && holds.length === 0, 'preservation-required')
      result.disposed = true
      break
    default: throw new Refused('unknown-action')
  }
  return result
}

export function vault(paths, scope, rules) {
  validateScope(scope, rules)
  const roots = [paths.storage, paths.ledger, paths.receipts].map(directory)
  const [storage, ledger, receipts] = roots
  check(new Set(roots).size === 3 && roots.every(path => !roots.some(p => path.startsWith(p + sep))),
    'separate-ledger-required')
  const master = readPrivate(paths.key, 32)
  check(master.length === 32 && !roots.some(root => realpathSync(paths.key).startsWith(root + sep)),
    'separate-key-required')
  const record = scope.evidenceId
  const binding = digest(scope)
  const derive = label => hkdfSync('sha256', master, Buffer.from(record), 'administration/evidence/v1/' + label, 32)
  const auditKey = derive('audit'), wrapKey = derive('wrap')
  master.fill(0)
  const blob = join(storage, record + '.sealed'), wrapped = join(storage, record + '.key')
  const lock = join(ledger, record + '.lock')
  const eventPrefix = record + '.event-'
  const auditName = sequence => eventPrefix + String(sequence).padStart(10, '0')
  const purpose = label => binding + '/' + label

  function locked(operation) {
    writePrivate(lock, Buffer.from('locked'))
    try { return operation() } finally { unlinkSync(lock) }
  }

  function load() {
    const history = []
    let state = { head: initial, kind: null, reviewAt: null, holds: [], disposed: false }
    const files = readdirSync(ledger)
    const events = files.filter(n => n.startsWith(eventPrefix)).sort()
    const anchors = readdirSync(receipts).filter(n => n.startsWith(eventPrefix)).sort()
    check(digest(events) === digest(anchors), 'receipt-count-mismatch')
    for (const name of events) {
      check(name === auditName(history.length + 1), 'missing-audit-event')
      const bytes = readPrivate(join(ledger, name))
      check(readPrivate(join(receipts, name), 64).toString('ascii') === hash(bytes), 'receipt-mismatch')
      const event = JSON.parse(decoder.decode(decrypt(auditKey, purpose(name), bytes)))
      check(event.previous === state.head && !state.disposed, 'invalid-audit-chain')
      state = { ...event.state, head: hash(bytes) }
      history.push({ at: event.at, action: event.action, basis: event.basis, actors: event.actors,
        head: state.head, approvalDigest: event.approvalDigest })
    }
    const denials = files.filter(n => n.startsWith(record + '.denied-')).map(name =>
      JSON.parse(decoder.decode(decrypt(auditKey, 'denied/' + name, readPrivate(join(ledger, name))))))
    return { state, history, denials }
  }

  function recordDenial(approvals) {
    const name = record + '.denied-' + randomUUID()
    const actors = Array.isArray(approvals) ? approvals.slice(0, 2).map(a => a?.actor).filter(id => rules.actors.has(id)) : []
    const bytes = Buffer.from(JSON.stringify({ at: new Date().toISOString(), outcome: 'denied', claimedActors: actors }))
    writePrivate(join(ledger, name), encrypt(auditKey, 'denied/' + name, bytes))
    flush(ledger)
  }

  function storeContent(request, path) {
    const data = readEvidence(path, request.parameters.kind)
    check(hash(data) === request.parameters.contentHash, 'different-evidence')
    const key = randomBytes(32)
    try {
      writePrivate(wrapped, encrypt(wrapKey, purpose('key'), key))
      writePrivate(blob, encrypt(key, purpose('blob'), data))
      flush(storage)
    } finally { key.fill(0); data.fill(0) }
  }

  function readPreview() {
    const key = decrypt(wrapKey, purpose('key'), readPrivate(wrapped))
    try {
      const bytes = decrypt(key, purpose('blob'), readPrivate(blob, 65536 + 28))
      try { return preview(bytes) } finally { bytes.fill(0) }
    } finally { key.fill(0) }
  }

  return {
    status: () => locked(() => {
      const { state, history, denials } = load()
      return { ...state, reviewDue: !state.disposed && Date.parse(state.reviewAt) <= Date.now(),
        stored: existsSync(blob) && existsSync(wrapped), history, denials }
    }),
    prepare: request => locked(() => {
      validate(request, rules)
      check(digest(request.scope) === binding)
      next(load().state, request)
      return request
    }),
    execute: (request, approvals, input, privateTerminal = false) => locked(() => {
      let prepared
      try {
        authorize(request, rules, approvals)
        check(request.action !== 'preview' || privateTerminal === true, 'private-terminal-required')
        check(digest(request.scope) === binding, 'wrong-scope')
        const { state, history } = load()
        const updated = next(state, request)
        check(request.action === 'seal' ? !!input : !input)
        if (request.action === 'seal') storeContent(request, input)
        const result = request.action === 'preview' ? readPreview() : null
        const event = { at: new Date().toISOString(), action: request.action, previous: state.head,
          basis: request.basis, actors: approvals.map(item => item.actor),
          approvalDigest: digest([request, approvals]), state: updated }
        const name = auditName(history.length + 1)
        const bytes = encrypt(auditKey, purpose(name), Buffer.from(JSON.stringify(event)))
        // Commit the audit record before releasing even a clipped preview or removing a wrapped key.
        writePrivate(join(ledger, name), bytes)
        flush(ledger)
        const head = hash(bytes)
        writePrivate(join(receipts, name), Buffer.from(head))
        flush(receipts)
        prepared = { head, result }
      } catch (error) {
        recordDenial(approvals)
        throw error
      }
      if (request.action === 'dispose') {
        unlinkSync(wrapped)
        unlinkSync(blob)
        flush(storage)
      }
      return prepared
    })
  }
}
