#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { approve, check, hash, initial, policy, Refused, requestFor } from './approvals.mjs'
import { readEvidence, readPrivate, vault, writePrivate } from './vault.mjs'

function main(args) {
  const [operation, policyPath, ...rest] = args
  check(['sign', 'status', 'prepare', 'execute'].includes(operation), 'usage-see-docs-evidence')
  const rules = policy(JSON.parse(readFileSync(policyPath, 'utf8')))
  const read = path => JSON.parse(readPrivate(path).toString('utf8'))
  const save = (path, value) => writePrivate(path, Buffer.from(JSON.stringify(value, null, 2)))
  if (operation === 'sign') {
    check(rest.length === 4)
    const [request, actor, privateKey, output] = rest
    save(output, approve(read(request), rules, actor, readPrivate(privateKey)))
    return
  }

  const scope = read(rest.shift())
  const service = vault({
    storage: process.env.EVIDENCE_STORE,
    ledger: process.env.EVIDENCE_LEDGER,
    receipts: process.env.EVIDENCE_RECEIPTS,
    key: process.env.EVIDENCE_MASTER_KEY
  }, scope, rules)

  if (operation === 'status') {
    check(rest.length === 0)
    console.log(JSON.stringify(service.status()))
    return
  }
  if (operation === 'prepare') {
    const [output, expected, action, basis, ...values] = rest
    let parameters = {}
    if (action === 'seal') {
      check(values.length === 3 && expected === 'initial')
      const [kind, reviewAt, path] = values
      const bytes = readEvidence(path, kind)
      parameters = { kind, reviewAt, contentHash: hash(bytes) }
      bytes.fill(0)
    } else if (action === 'renew') {
      check(values.length === 1)
      parameters = { reviewAt: values[0] }
    } else if (action === 'release') {
      check(values.length === 1)
      parameters = { hold: values[0] }
    } else check(values.length === 0)
    const request = requestFor(scope, rules, expected === 'initial' ? initial : expected, action, basis, parameters)
    save(output, service.prepare(request))
    return
  }
  check(rest.length === 3 || rest.length === 4)
  const [requestPath, left, right, input] = rest
  const request = read(requestPath)
  // The preview is never a file export or a response from an HTTP server.
  const { head, result } = service.execute(request, [read(left), read(right)], input, process.stdout.isTTY)
  console.log(JSON.stringify({ head }))
  if (result) console.log(result.line + (result.clipped ? ' [clipped]' : ''))
}

try { main(process.argv.slice(2)) }
catch (error) {
  console.error(error instanceof Refused ? error.message : 'Evidence operation failed. Verify the independent audit receipt.')
  process.exitCode = 1
}
