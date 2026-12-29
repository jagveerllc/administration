import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkScope, MigrationError, plan } from './mapping.mjs'

const scope = checkScope({ sourceDatabase: 'accounts', targetDatabase: 'administration', product: 'example',
  instance: 'example-1', profiles: 'retain-accounts', kinds: ['post'], reviewerCandidates: [] })
const openedAt = '2026-01-01T00:00:00.123456+00:00'
const row = { Id: 'cas_00000000000000000000000001', Kind: 'post', Product: 'example', ItemId: 'abc',
  Version: 'v1', AuthorWorkspaceId: 'ws_00000000000000000000000002', WorkspaceKind: 'Personal',
  PersonalOwner: 'subject', Revision: 2, State: 'Open', Hidden: false,
  OpenedAt: openedAt, ClosedAt: null, UrgentAt: null }
const report = { Id: 'rep_00000000000000000000000003', Product: 'example', Version: 'v1', CaseId: row.Id,
  Category: 'Copyright', Reason: 'reason', CreatedAt: openedAt, DecidedAt: null }
const data = { cases: [row], reports: [report], decisions: [], conflicts: false }

test('no implicit roles or broad product, workspace or profile mappings', () => {
  for (const override of [{ instance: '*' }, { kinds: ['profile'] }, { kinds: ['post', 'post'] },
    { profiles: 'all' }, { product: 'accounts' }, { reviewerCandidates: ['workspace/foo'] }, { grant: true }])
    assert.throws(() => checkScope({ ...scope, ...override }), MigrationError)
  for (const override of [{ Hidden: true }, { WorkspaceKind: 'Agent' }, { PersonalOwner: null },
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
  for (const override of [{ conflicts: true }, { cases: [row, row] }, { reports: [] },
    { decisions: [{ CaseId: row.Id }] }, { reports: [{ ...report, CaseId: 'bad' }] },
    { reports: [report, { ...report, Id: 'rep_00000000000000000000000004', Category: 'Spam' }] }])
    assert.throws(() => plan(scope, { ...data, ...override }), MigrationError)
  assert.equal(plan(scope, { ...data, cases: [], reports: [] }).manifest.cases, 0)
})
