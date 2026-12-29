import { createHash } from 'node:crypto'

import { sources, target } from './schemas.mjs'

export const format = 'administration.legacy-items.v2'

export const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function requireValid(ok, reason = 'Invalid legacy data') {
  if (!ok) throw new MigrationError(reason)
}
export class MigrationError extends Error {}

function exact(row, names) {
  requireValid(row && Object.keys(row).length === names.split(' ').length &&
    names.split(' ').every(key => Object.hasOwn(row, key)))
}
function text(value, max, optional = false) {
  return optional && value === null || typeof value === 'string' && value.trim().length > 0 &&
    value.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(value)
}
function subject(value) {
  return text(value, 255) && !value.startsWith('workspace/')
}
function id(value) {
  return typeof value === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(value)
}
function time(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?\+00:00$/.test(value) &&
    !Number.isNaN(Date.parse(value))
}
function plusHours(at, hours) {
  return new Date(Date.parse(at) + hours * 3600000).toISOString().slice(0, 19) + at.slice(19)
}

// Accounts computes the same revision over the frozen, product-scoped ReportCases rows.
// Legacy IDs are ASCII. Do not sort by SQL locale or JSON key ordering.
export function receipt(manifest, cases) {
  const revision = createHash('sha256')
  for (const row of cases.slice().sort((a, b) => a.Id < b.Id ? -1 : a.Id > b.Id ? 1 : 0))
    revision.update(`${row.Id}|${row.Revision}|${row.Hidden}|${row.State}\n`, 'utf8')
  return { Product: manifest.product, Instance: manifest.instance, Digest: manifest.digest,
    SourceRevision: revision.digest('hex') }
}

// Database times are UTC, to microsecond precision. Do not round an appeal across its deadline.
function comparable(at) {
  return at.slice(0, 19) + at.slice(19, -6).replace(/^\./, '').padEnd(6, '0')
}

export function checkScope(scope) {
  exact(scope, 'sourceDatabase targetDatabase product instance kinds profiles reviewerCandidates')
  for (const name of [scope.sourceDatabase, scope.targetDatabase])
    requireValid(typeof name === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/.test(name), 'Check database names')
  requireValid(typeof scope.product === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(scope.product) &&
    scope.product !== 'accounts' && id(scope.instance) &&
    scope.profiles === 'retain-accounts', 'Check product, instance and profile authority')
  const { kinds, reviewerCandidates } = scope
  requireValid(Array.isArray(kinds) && kinds.length && kinds.every(k => id(k) && k !== 'profile' && k !== 'agent' && k.length <= 32) &&
    new Set(kinds).size === kinds.length, 'Use a distinct list of authorized item kinds')
  requireValid(Array.isArray(reviewerCandidates) && reviewerCandidates.every(subject) &&
    new Set(reviewerCandidates).size === reviewerCandidates.length, 'Check candidate subjects')
  // Stable ordering makes the scope digest independent of JSON formatting.
  return { sourceDatabase: scope.sourceDatabase, targetDatabase: scope.targetDatabase, product: scope.product,
    instance: scope.instance, kinds: [...kinds].sort(), profiles: scope.profiles,
    reviewerCandidates: [...reviewerCandidates].sort() }
}

function uuid(hex) {
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20,32)].join('-')
}

function legacyId(value, prefix) {
  requireValid(typeof value === 'string' && value.startsWith(prefix + '_') &&
    /^[0-7][0-9a-hjkmnp-tv-z]{25}$/.test(value.slice(prefix.length + 1)), 'Unknown legacy identifier')
  // Lossless bit-for-bit ULID mapping, including the timestamp. No random remapping on retry.
  let n = 0n
  for (const digit of value.slice(prefix.length + 1))
    n = (n << 5n) + BigInt('0123456789abcdefghjkmnpqrstvwxyz'.indexOf(digit))
  requireValid(n > 0n)
  return uuid(n.toString(16).padStart(32, '0'))
}

const categories = new Set(['Spam', 'Harassment', 'Unsafe', 'Illegal', 'Copyright', 'Impersonation', 'Malware', 'Other'])

export function plan(scope, data) {
  checkScope(scope)
  exact(data, 'source cases decisions reports conflicts')
  const source = data.source
  requireValid(sources.includes(source), 'Unsupported Accounts release')
  requireValid(data.conflicts === false, 'Reviewer candidates conflict with a reported workspace or reporter')
  requireValid(['cases', 'reports', 'decisions'].every(key => Array.isArray(data[key])))
  const { instance } = scope
  const records = new Map(), items = new Set(), reportIds = new Set()
  const Cases = [], Entries = [], Decisions = [], Clocks = []
  for (const row of data.cases) {
    exact(row, 'Id Product Kind ItemId Version AuthorWorkspaceId Revision State Hidden OpenedAt ClosedAt UrgentAt WorkspaceKind PersonalOwner HasCopy ImageCount')
    requireValid(typeof row.HasCopy === 'boolean' && Number.isSafeInteger(row.ImageCount) && row.ImageCount >= 0,
      'Invalid evidence inventory')
    const Id = legacyId(row.Id, 'cas')
    legacyId(row.AuthorWorkspaceId, 'ws')
    const item = JSON.stringify([row.Kind, row.ItemId])
    requireValid(!items.has(item) && !records.has(row.Id), 'Duplicate item or case')
    items.add(item)
    requireValid(row.Product === scope.product && scope.kinds.includes(row.Kind) &&
      typeof row.ItemId === 'string' && row.ItemId !== '00000000-0000-0000-0000-000000000000' &&
      /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(row.ItemId) &&
      text(row.Version, 64), 'Item outside approved scope')
    requireValid(Number.isSafeInteger(row.Revision) && row.Revision > 0 && row.Revision <= 4294967295)
    requireValid(['Open', 'Appealed', 'Closed'].includes(row.State) && time(row.OpenedAt) &&
      (row.State === 'Closed' ? time(row.ClosedAt) : row.ClosedAt === null) &&
      (row.UrgentAt === null || row.State !== 'Closed' && time(row.UrgentAt)), 'Invalid case state or clocks')
    requireValid(row.WorkspaceKind === 'Personal' && subject(row.PersonalOwner) ||
      row.WorkspaceKind === 'Team' && row.PersonalOwner === null, 'Unresolved workspace owner')
    records.set(row.Id, { Id, row, reports: [], decisions: [] })
  }
  for (const report of data.reports) {
    exact(report, 'Id CaseId Product Version Category Reason CreatedAt DecidedAt')
    legacyId(report.Id, 'rep')
    requireValid(!reportIds.has(report.Id) && records.has(report.CaseId) && report.Product === scope.product &&
      text(report.Version, 64) && categories.has(report.Category) && text(report.Reason, 1000, true) &&
      time(report.CreatedAt) && (report.DecidedAt === null || time(report.DecidedAt)), 'Invalid or orphaned report')
    reportIds.add(report.Id)
    records.get(report.CaseId).reports.push(report)
  }
  let prior = 0n
  for (const d of data.decisions) {
    exact(d, 'Id CaseId Version Hidden Reason DecidedAt Temporary Moderator Appeal')
    const record = records.get(d.CaseId)
    requireValid(record && typeof d.Id === 'string' && /^[1-9]\d{0,18}$/.test(d.Id) &&
      BigInt(d.Id) > prior && BigInt(d.Id) <= 9223372036854775807n, 'Invalid decision order or link')
    prior = BigInt(d.Id)
    requireValid(typeof d.Hidden === 'boolean' && typeof d.Temporary === 'boolean' && time(d.DecidedAt) &&
      text(d.Version, 64) && text(d.Reason, 1000, true))
    requireValid(d.Temporary ? d.Hidden && d.Moderator === null && d.Reason === null :
      subject(d.Moderator), 'Unresolved decision actor')
    if (d.Appeal !== null) {
      exact(d.Appeal, 'CreatedAt Text')
      requireValid(!d.Temporary && d.Hidden && time(d.Appeal.CreatedAt) && text(d.Appeal.Text, 2000) &&
        !record.decisions.at(-1)?.Appeal && comparable(d.Appeal.CreatedAt) >= comparable(d.DecidedAt) &&
        comparable(d.Appeal.CreatedAt) < comparable(plusHours(d.DecidedAt, 24 * 30)), 'Invalid appeal')
    }
    const previousAppeal = record.decisions.at(-1)?.Appeal
    requireValid(!previousAppeal || !d.Temporary && comparable(d.DecidedAt) >= comparable(previousAppeal.CreatedAt),
      'Invalid appeal resolution')
    record.decisions.push(d)
    // Source positions are global, sparse and 64-bit. Preserve their exact IDs in internal history.
    Decisions.push({ Instance: instance, Position: Decisions.length + 1, CaseId: record.Id, Kind: record.row.Kind,
      ItemId: record.row.ItemId, Version: d.Version, Hidden: d.Hidden, Temporary: d.Temporary, At: d.DecidedAt })
  }

  let missingReports = 0
  for (const { Id, row, reports, decisions } of records.values()) {
    const last = decisions.at(-1), closed = row.State === 'Closed', appealed = row.State === 'Appealed'
    requireValid((last?.Hidden ?? false) === row.Hidden, 'Case visibility disagrees with feed')
    requireValid(!!last?.Appeal === appealed && (!closed || last && !last.Temporary && last.DecidedAt === row.ClosedAt) &&
      (row.State !== 'Open' || !row.Hidden || last.Temporary), 'Unresolved case decision')
    const active = reports.filter(r => !r.DecidedAt)
    requireValid(!closed || !active.length, 'Closed case has outstanding reports')
    requireValid(!appealed || row.OpenedAt === last.Appeal.CreatedAt, 'Unresolved appeal clock')
    requireValid(!appealed || !active.length && !row.UrgentAt,
      'Reconcile concurrent reports and appeals independently before cutover')
    // Reports can disappear via reporter-account erasure without closing the item case.
    // Do not drop a surviving restriction or fabricate an applicant.
    const missing = row.State === 'Open' && !active.length
    if (missing) missingReports++
    const hold = !closed || row.HasCopy || row.ImageCount > 0
    const answered = closed && !!decisions.at(-2)?.Appeal
    const legal = reports.some(r => r.Category === 'Copyright')
    requireValid(!active.some(r => r.Category === 'Copyright') || active.length === 1,
      'Separate overlapping open copyright reports before cutover')
    const clocks = [legal ? 'copyright' : 'report']
    if (appealed) clocks.push('appeal')
    for (const category of clocks) {
      const due = category === 'appeal' ? plusHours(last.Appeal.CreatedAt, 24) :
        appealed ? last.DecidedAt : row.UrgentAt ?? (missing ? row.OpenedAt : plusHours(row.OpenedAt, legal ? 24 : 48))
      Clocks.push({ Id: uuid(hash([format, Id, category])), CaseId: Id, Category: category,
        PolicyVersion: 1, DueAt: due, ClosedAt: appealed && category !== 'appeal' ? last.DecidedAt : row.ClosedAt })
    }
    const metadata = { source, caseId: row.Id, product: row.Product, workspaceId: row.AuthorWorkspaceId,
      revision: row.Revision, version: row.Version, openedAt: row.OpenedAt, urgentAt: row.UrgentAt,
      sourceCopy: row.HasCopy, sourceImages: row.ImageCount }
    let revision = 0
    function entry(action, at, message, staff = false, actor = null, audience = 'internal') {
      const Revision = ++revision
      Entries.push({ RequestId: uuid(hash([format, Id, Revision])), CaseId: Id, Revision, Staff: staff,
        Subject: actor, Action: action, Audience: audience, At: at, Message: message,
        Fingerprint: hash([format, Id, Revision, action, at, message, actor]) })
    }
    entry('legacy-import', row.OpenedAt, JSON.stringify(metadata))
    if (hold) entry('legacy-preserve', row.OpenedAt,
      'Review the retained source archive and outstanding obligations before releasing this hold.')
    if (missing) entry('legacy-reconcile', row.OpenedAt,
      'No active report remains. Check the original case and its visibility before making a decision.')
    for (const r of reports)
      entry('legacy-report', r.CreatedAt, JSON.stringify({ id: r.Id, category: r.Category,
        version: r.Version, decidedAt: r.DecidedAt, reason: r.Reason }))
    for (const d of decisions) {
      entry('legacy-decision', d.DecidedAt, JSON.stringify({ id: d.Id, hidden: d.Hidden,
        version: d.Version, temporary: d.Temporary, reason: d.Reason }), true, d.Moderator)
      if (d === last && d.Hidden && d.Reason)
        entry('restrict', d.DecidedAt, d.Reason, true, d.Moderator, 'owner')
      if (d.Appeal) entry('appeal', d.Appeal.CreatedAt, d.Appeal.Text, false, null, d === last ? 'owner' : 'internal')
    }
    Cases.push({ Id, Instance: instance, Kind: clocks[0], Reference: row.Kind + '/' + row.ItemId,
      ItemKind: row.Kind, ItemId: row.ItemId, ItemVersion: row.Hidden ? last.Version : row.Version,
      Owner: row.WorkspaceKind === 'Team' ? 'workspace/' + row.AuthorWorkspaceId : row.PersonalOwner,
      Representative: false, ReceivedAt: row.OpenedAt, ClosedAt: row.ClosedAt, Revision: revision,
      DueAt: closed ? null : Clocks.at(-1).DueAt,
      Priority: row.UrgentAt || missing ? 'urgent' : legal ? 'specialist' : 'routine',
      Status: closed ? 'closed' : appealed ? 'appealed' : missing ? 'escalated' : 'new',
      Restriction: last && !last.Temporary ? row.Hidden : null, Verified: false, Held: hold,
      Appealed: appealed || answered, DecidedBy: (answered ? decisions.at(-2) : last)?.Moderator ?? null })
  }
  const digest = hash({ format, source, target, scope, data, Cases, Entries, Clocks, Decisions })
  const Heads = [{ Instance: instance, Epoch: uuid(hash([format, 'epoch', digest])), Position: Decisions.length, Acknowledged: 0 }]
  const manifest = { format, source, target, digest, instance, product: scope.product, cases: Cases.length,
    decisions: Decisions.length, reports: data.reports.length, hidden: data.cases.filter(c => c.Hidden).length,
    held: Cases.filter(c => c.Held).length, missingReports,
    sourceCopies: data.cases.filter(c => c.HasCopy).length,
    sourceImages: data.cases.reduce((sum, c) => sum + c.ImageCount, 0),
    pendingAppeals: data.cases.filter(c => c.State === 'Appealed').length,
    temporary: data.cases.filter(c => c.Hidden && c.State === 'Open').length,
    outstanding: Cases.filter(c => c.Status !== 'closed').length, appeals: data.decisions.filter(d => d.Appeal).length,
    candidates: scope.reviewerCandidates.length, grants: 0 }
  return { manifest, rows: { database: scope.targetDatabase, instance, Heads, Cases, Entries, Clocks, Decisions } }
}
