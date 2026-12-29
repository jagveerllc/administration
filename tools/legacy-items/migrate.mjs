#!/usr/bin/env node
// Run each phase on its own offline host. psql reads a single service from the environment.
import { spawnSync } from 'node:child_process'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFileSync, lstatSync, writeFileSync } from 'node:fs'
import { checkScope, format, hash, MigrationError, plan, requireValid, receipt } from './mapping.mjs'

import { sourcePin, targetMatches } from './schemas.mjs'

const maxBytes = 64 * 1024 * 1024
const domain = Buffer.from(format)
const b64 = data => Buffer.from(JSON.stringify(data)).toString('base64')
const template = name => readFileSync(new URL(name + '.sql', import.meta.url), 'utf8')

function file(path, limit, isKey = false) {
  const stats = lstatSync(path)
  requireValid(stats.isFile() && stats.size <= limit, 'Expected a bounded regular file')
  if (isKey) requireValid(stats.size === 32 && (stats.mode & 0o077) === 0, 'Expected a private 32-byte key file')
  return readFileSync(path)
}

function encrypt(data, key) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(domain)
  const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()])
  const bytes = Buffer.concat([nonce, cipher.getAuthTag(), body])
  requireValid(bytes.length <= maxBytes, 'Transfer exceeds 64 MiB')
  return bytes
}

function decrypt(bytes, key) {
  requireValid(bytes.length > 28)
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  decipher.setAAD(domain)
  decipher.setAuthTag(bytes.subarray(12, 28))
  const plain = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()])
  return JSON.parse(plain.toString('utf8'))
}

function psql(input) {
  requireValid(/^[a-zA-Z0-9_-]+$/.test(process.env.PGSERVICE ?? ''), 'Select a single PGSERVICE on this host')
  const result = spawnSync('psql', ['-XqAtw', '-v', 'ON_ERROR_STOP=1'], {
    input, encoding: 'utf8', maxBuffer: maxBytes, timeout: 180000
  })
  // Never copy PostgreSQL errors or the text of failed rows into logs.
  requireValid(!result.error && result.status === 0 && result.stdout.trim(),
    'Database step refused. Check the service, schema, approved scope, size limit and existing records.')
  return result.stdout.trim()
}

function importSql(rows, commit) {
  const names = ['Heads', 'Cases', 'Entries', 'Clocks', 'Decisions']
  const each = fn => names.map(name => fn('"' + name + '"', name)).join('\n')
  return template('import').replace('@TARGET_MATCHES@', targetMatches).replace('@DATA@', b64(rows))
    .replace('@STAGE@', each((t, name) =>
      `CREATE TEMP TABLE ${t} ON COMMIT DROP AS
       SELECT * FROM jsonb_populate_recordset(NULL::public.${t}, payload->'${name}');`))
    .replace('@INSERT@', each(t => `INSERT INTO public.${t} SELECT * FROM pg_temp.${t};`))
    .replace('@COMPARE@', each((t, name) => {
      const where = (name === 'Entries' || name === 'Clocks')
        ? '"CaseId" IN (SELECT "Id" FROM pg_temp."Cases")' : '"Instance"=queue'
      const actual = `SELECT * FROM public.${t} WHERE ${where}`
      const expected = `SELECT * FROM pg_temp.${t}`
      return `IF EXISTS((${actual}) EXCEPT ALL (${expected})) OR EXISTS((${expected}) EXCEPT ALL (${actual}))
              THEN RAISE EXCEPTION 'Mismatch in ${name}'; END IF;`
    }))
    .replace('@FINISH@', commit ? 'COMMIT' : 'ROLLBACK')
}

function main(args) {
  const [mode, scopePath, keyPath, transferPath, approved] = args
  requireValid(['export', 'verify', 'rehearse', 'apply'].includes(mode) &&
    args.length === (mode === 'apply' ? 5 : 4),
  'Usage: node migrate.mjs export|verify|rehearse|apply scope.json key.bin transfer.bin [approved-sha256]')
  const scope = checkScope(JSON.parse(file(scopePath, 65536).toString('utf8')))
  const key = file(keyPath, 32, true)
  if (mode === 'export') {
    const sql = template('export').replace('@SCOPE@', b64(scope)).replace('@SOURCE_PIN@', sourcePin)
    const data = JSON.parse(psql(sql))
    const { manifest } = plan(scope, data)
    writeFileSync(transferPath, encrypt({ scope, manifest, data }, key), { flag: 'wx', mode: 0o600 })
    return manifest
  }

  const bundle = decrypt(file(transferPath, maxBytes), key)
  requireValid(hash(scope) === hash(bundle.scope), 'Approved scope does not match the transfer')
  const { manifest, rows } = plan(scope, bundle.data)
  requireValid(hash(bundle.manifest) === hash(manifest), 'Manifest verification failed')
  if (mode === 'verify') return manifest
  const commit = mode === 'apply'
  requireValid(!commit || approved === manifest.digest, 'Expected exact independently approved manifest digest')
  requireValid(psql(importSql(rows, commit)) === 'matched', 'Missing transaction confirmation')
  // No cutover receipt until psql exits successfully after commit and full row comparison.
  return commit ? { ...manifest, receipt: receipt(manifest, bundle.data.cases) } : manifest
}

try {
  console.log(JSON.stringify({ mode: process.argv[2], ...main(process.argv.slice(2)) }))
} catch (error) {
  console.error(error instanceof MigrationError ? error.message : 'Unable to open, authenticate or parse migration input.')
  process.exitCode = 1
}
