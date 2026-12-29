import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkScope, MigrationError, plan, receipt } from './mapping.mjs'

const scope = checkScope({ sourceDatabase: 'accounts', targetDatabase: 'administration', product: 'example',
  instance: 'example-1', profiles: 'retain-accounts', kinds: ['post'], reviewerCandidates: [] })
const openedAt = '2026-01-01T00:00:00.123456+00:00'
const row = { Id: 'cas_00000000000000000000000001', Kind: 'post', Product: 'example', ItemId: '00000000-0000-0000-0000-000000000001',
  Version: 'v1', AuthorWorkspaceId: 'ws_00000000000000000000000002', WorkspaceKind: 'Personal',
  HasCopy: false, ImageCount: 0, PersonalOwner: 'subject', Revision: 2, State: 'Open', Hidden: false,
  OpenedAt: openedAt, ClosedAt: null, UrgentAt: null }
const report = { Id: 'rep_00000000000000000000000003', Product: 'example', Version: 'v1', CaseId: row.Id,
  Category: 'Copyright', Reason: 'reason', CreatedAt: openedAt, DecidedAt: null }
const data = { source: '20261226185613_UrgentReports', cases: [row], reports: [report], decisions: [], conflicts: false }

test('no implicit roles or broad product, workspace or profile mappings', () => {
  for (const override of [{ instance: '*' }, { kinds: ['agent'] }, { kinds: ['profile'] }, { kinds: ['post', 'post'] },
    { profiles: 'all' }, { product: 'accounts' }, { reviewerCandidates: ['workspace/foo'] }, { grant: true }])
    assert.throws(() => checkScope({ ...scope, ...override }), MigrationError)
  for (const override of [{ ItemId: 'abc' }, { ItemId: '00000000-0000-0000-0000-000000000000' },
    { ItemId: '00000000-0000-0000-0000-0000000000AB' }, { Hidden: true }, { WorkspaceKind: 'Agent' }, { PersonalOwner: null },
    { PersonalOwner: 'workspace/test' }, { Product: 'elsewhere' }, { Kind: 'comment' },
    { State: 'Closed' }, { State: 'Appealed' }, { Revision: 0 }])
    assert.throws(() => plan(scope, { ...data, cases: [{ ...row, ...override }] }), MigrationError)
})

test('open legal reports keep UTC precision, have no new credentials and get specialist clocks', () => {
  const { manifest, rows } = plan(scope, data)
  assert.equal(manifest.outstanding, 1)
  assert.equal(rows.Cases[0].Id, '00000000-0000-0000-0000-000000000001')
  assert.equal(rows.Cases[0].Kind, 'copyright')
  assert.equal(rows.Cases[0].Priority, 'specialist')
  assert.equal(rows.Clocks[0].DueAt, '2026-01-02T00:00:00.123456+00:00')
  assert.equal(rows.Cases[0].Applicant, undefined)
  assert.equal(rows.Cases[0].AccessHash, undefined)
  assert.equal(rows.Entries.every(e => e.Audience === 'internal'), true)
  assert.equal(manifest.grants, 0)
  assert.deepEqual(plan(scope, data), { manifest, rows })
})

test('ambiguous, empty and corrupt records fail explicitly', () => {
  for (const override of [{ conflicts: true }, { cases: [row, row] }, { source: 'other-release' },
    { decisions: [{ CaseId: row.Id }] }, { reports: [{ ...report, CaseId: 'bad' }] },
    { reports: [report, { ...report, Id: 'rep_00000000000000000000000004', Category: 'Spam' }] }])
    assert.throws(() => plan(scope, { ...data, ...override }), MigrationError)
  assert.equal(plan(scope, { ...data, cases: [], reports: [] }).manifest.cases, 0)
})

test('case revisions are bound to the Accounts ordinal receipt format', () => {
  assert.equal(checkScope({ ...scope, product: 'example_product' }).product, 'example_product')
  const other = { Id: 'cas_00000000000000000000000002', Revision: 3, Hidden: true, State: 'Closed' }
  const { manifest } = plan(scope, data)
  const receiptFor = rows => receipt(manifest, rows).SourceRevision
  const expected = 'bd00dc80d09cb0a758d236d407a6370ed47a1ea7fe01f6cdf7263c6ed5c10570'
  assert.equal(receiptFor([other, row]), expected)
  assert.equal(receiptFor([row, other]), expected)
  for (const change of [{ Revision: 3 }, { Hidden: true }, { State: 'Appealed' }])
    assert.notEqual(receiptFor([other, { ...row, ...change }]), expected)
})

test('a surviving case with erased reports retains its temporary hide and receives urgent review', () => {
  const { manifest, rows } = plan(scope, { ...data, reports: [], cases: [{ ...row, Hidden: true }],
    decisions: [{ Id: '1', CaseId: row.Id, Version: row.Version, Hidden: true, Reason: null, DecidedAt: openedAt,
      Temporary: true, Moderator: null, Appeal: null }] })
  assert.equal(manifest.missingReports, 1)
  assert.equal(manifest.temporary, 1)
  const [ticket] = rows.Cases
  assert.equal(ticket.Held, true)
  assert.equal(ticket.Status, 'escalated')
  assert.equal(ticket.Priority, 'urgent')
  assert.equal(ticket.DueAt, openedAt)
  assert.equal(ticket.Applicant, undefined)
  assert.equal(ticket.Restriction, null)
  assert.equal(rows.Decisions[0].Hidden, true)
  assert.equal(rows.Decisions[0].Temporary, true)
  assert.equal(rows.Entries.some(e => e.Action === 'legacy-reconcile' && e.Audience === 'internal'), true)
})

test('enforce the original appeal deadline, independent reviewer and finality', () => {
  const at = '2026-01-31T00:00:00.123455+00:00'
  const appeal = { CreatedAt: at, Text: 'Review' }
  const decision = { Id: '1', CaseId: row.Id, Version: 'v1', Hidden: true, Reason: 'test', DecidedAt: openedAt,
    Temporary: false, Moderator: 'staff', Appeal: appeal }
  const pending = { ...row, Hidden: true, OpenedAt: at, State: 'Appealed' }
  const input = { ...data, reports: [], cases: [pending], decisions: [decision] }
  const { rows } = plan(scope, input)
  assert.equal(rows.Cases[0].DueAt, '2026-02-01T00:00:00.123455+00:00')
  assert.equal(rows.Cases[0].DecidedBy, 'staff')
  assert.equal(rows.Clocks.find(c => c.Category === 'report').ClosedAt, openedAt)
  assert.equal(rows.Clocks.find(c => c.Category === 'appeal').ClosedAt, null)
  assert.throws(() => plan(scope, { ...input, reports: [report] }), MigrationError)
  for (const timestamp of ['2026-01-31T00:00:00.123456+00:00', '2026-01-01T00:00:00.12345+00:00'])
    assert.throws(() => plan(scope, { ...input, cases: [{ ...pending, OpenedAt: timestamp }],
      decisions: [{ ...decision, Appeal: { ...appeal, CreatedAt: timestamp } }] }), MigrationError)
  const answer = { ...decision, Id: '2', Moderator: 'appeal-reviewer', DecidedAt: '2026-02-01T00:00:00+00:00', Appeal: null }
  const final = plan(scope, { ...input, decisions: [decision, answer],
    cases: [{ ...pending, State: 'Closed', ClosedAt: answer.DecidedAt }] })
  assert.equal(final.rows.Cases[0].Appealed, true)
  assert.equal(final.rows.Cases[0].DecidedBy, 'staff')
  assert.equal(final.manifest.pendingAppeals, 0)
  assert.equal(final.manifest.appeals, 1)
  assert.throws(() => plan(scope, { ...input, decisions: [decision, { ...answer,
    Appeal: { ...appeal, CreatedAt: answer.DecidedAt } }], cases: [{ ...pending, OpenedAt: answer.DecidedAt }] }), MigrationError)
})
