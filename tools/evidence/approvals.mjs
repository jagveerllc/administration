// Offline statements carry a single action on a single evidence record. No bearer grants.
import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto'

export class Refused extends Error {}
export function check(ok, code = 'invalid-request') {
  if (!ok) throw new Refused(code)
}
export function shape(item, names) {
  const keys = names ? names.split(' ') : []
  check(item && Object.keys(item).length === keys.length && keys.every(k => Object.hasOwn(item, k)))
}
export const hash = bytes => createHash('sha256').update(bytes).digest('hex')
export const digest = value => hash(JSON.stringify(value))
export const guid = v => typeof v === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v) && /[1-9a-f]/.test(v)
const id = v => typeof v === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(v)
const token = v => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(v)
const sha = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const signatureData = request => Buffer.from('administration/evidence-approval/v1\n' + JSON.stringify(request))
export const initial = '0'.repeat(64)

export function policy(document) {
  shape(document, 'instance actors')
  check(id(document.instance) && Array.isArray(document.actors) && document.actors.length <= 200)
  const actors = new Map(), fingerprints = new Set()
  for (const actor of document.actors) {
    shape(actor, 'id role publicKey')
    check(id(actor.id) && !actors.has(actor.id) && ['custodian','reviewer','legal'].includes(actor.role))
    const key = createPublicKey({ key: Buffer.from(actor.publicKey, 'base64'), type: 'spki', format: 'der' })
    const normalized = key.export({ type: 'spki', format: 'der' }).toString('base64')
    check(key.asymmetricKeyType === 'ed25519' && normalized === actor.publicKey && !fingerprints.has(normalized))
    fingerprints.add(normalized)
    actors.set(actor.id, { role: actor.role, key })
  }
  return { instance: document.instance, digest: digest(document), actors }
}

export function validateScope(scope, rules) {
  shape(scope, 'instance caseId evidenceId sourceRef')
  check(scope.instance === rules.instance && guid(scope.caseId) && guid(scope.evidenceId) && token(scope.sourceRef))
}

export function requestFor(scope, rules, head, action, basis, parameters) {
  return { version: 1, scope, policy: rules.digest, head, action, basis, parameters,
    nonce: randomUUID(), issuedAt: Date.now() }
}

export function validate(request, rules) {
  shape(request, 'version scope policy head action basis parameters nonce issuedAt')
  validateScope(request.scope, rules)
  check(request.version === 1 && request.policy === rules.digest && guid(request.nonce) &&
    sha(request.head) && token(request.basis))
  const now = Date.now()
  check(Number.isSafeInteger(request.issuedAt) && request.issuedAt <= now &&
    now - request.issuedAt < 15 * 60_000, 'approval-expired')
  const p = request.parameters
  switch (request.action) {
    case 'seal':
      shape(p, 'contentHash kind reviewAt')
      check(sha(p.contentHash) && ['text', 'opaque'].includes(p.kind) && request.head === initial)
      break
    case 'renew': shape(p, 'reviewAt'); break
    case 'release':
      shape(p, 'hold')
      check(token(p.hold) && p.hold !== request.basis)
      break
    case 'hold': case 'preview': case 'dispose': shape(p, ''); break
    default: throw new Refused('unknown-action')
  }
  if (request.action === 'seal' || request.action === 'renew')
    check(typeof p.reviewAt === 'string' && new Date(p.reviewAt).toISOString() === p.reviewAt &&
      Date.parse(p.reviewAt) > now && Date.parse(p.reviewAt) <= now + 366 * 86400000, 'invalid-review-date')
}

function roles(request) {
  return ['custodian', ['dispose', 'renew', 'release'].includes(request.action) ? 'legal' : 'reviewer']
}

export function approve(request, rules, actor, privateKeyBytes) {
  validate(request, rules)
  const key = createPrivateKey(privateKeyBytes)
  const member = rules.actors.get(actor)
  check(member && roles(request).includes(member.role) && member.key.equals(createPublicKey(key)), 'unapproved-key')
  return { actor, signature: sign(null, signatureData(request), key).toString('base64') }
}

export function authorize(request, rules, approvals) {
  validate(request, rules)
  const required = new Set(roles(request))
  check(Array.isArray(approvals) && approvals.length === required.size, 'missing-approval')
  for (const item of approvals) {
    shape(item, 'actor signature')
    const member = rules.actors.get(item.actor)
    check(member && required.delete(member.role) && typeof item.signature === 'string' &&
      verify(null, signatureData(request), member.key, Buffer.from(item.signature, 'base64')), 'invalid-approval')
  }
  check(required.size === 0, 'missing-approval')
}
