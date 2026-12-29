# Move legacy item decisions from Accounts

This offline tool handles **one Accounts product and one empty Administration queue** at a time.
Use the same reviewed revision of [the tool](../tools/legacy-items) at both ends. Restore
matching backups to isolated databases for rehearsal. The supported releases are exact.

| Role | Last EF migration | Synthetic test schema |
| --- | --- | --- |
| Accounts before delegation | `20261226185613_UrgentReports` | `source.sql` |
| Accounts with staff review history | `20261229071353_StaffReviewProvenance` | `source-current.sql` |
| Accounts with the creator marketplace schema | `20261229100200_CreatorSettlement` | `source-creators.sql` |
| Accounts with reviewed buyer remedies | `20261229103000_CreatorRemedies` | `source-remedies.sql` |
| Accounts with order support | `20261229104500_MarketplaceSupport` | `source-support.sql` |
| Administration | `20261229073029_RotateDispatch` | `target.sql` |

The tool compares every migration ID and the column names, types, nullability and key
constraints on the checked tables against [reviewed definitions](../tools/legacy-items/schemas.json).
Other releases and schema drift require a reviewed adapter and a fresh rehearsal. Version 2
transfers require a fresh export from the frozen source. Keep any earlier transfers secure
until their disposition has been approved.

## Scope and boundaries

* Accounts remains authoritative for global profiles, profile clearances, workspace membership
  and account status. Keep its visibility feed in service. Exclude `agent` and `profile` from the product
  feed. Agent records stay archived with Accounts. Retirement requires every legacy agent
  and global profile case to be closed and visible. Product item IDs must be nonzero
  lowercase UUIDs with dashes, matching the SDK. Reconcile malformed historical IDs at source.
  Reconcile each outstanding hold with an authorized reviewer before the final freeze.
  Keep the current service if a restriction still needs its legacy authority.
* The export reads selected case metadata, decisions, report categories and reasons, appeals
  and the minimum identity joins for ownership, prior decision makers and conflict checks.
  The tool excludes reporter identity fields, snapshot links and bodies, images, mail,
  authentication material and unrelated products. Free text can contain personal data.
  The manifest counts cases with source copies and total images as `sourceCopies` and
  `sourceImages`. Preserve the authorized archive and any legal holds separately under
  [evidence procedures](evidence.md) before changing services. Destination holds cover
  unresolved cases and any case with a surviving copy or image. A custodian must check the
  source archive and outstanding obligations before release. These holds cannot prevent
  legacy cleanup. The tool never deletes source data or automatically releases a hold.
* A legacy case becomes one case. Its prefixed ULID maps losslessly to a UUID by preserving all
  128 bits. The internal timeline retains the legacy case ID, revision, report and decision IDs,
  reasons, versions and timestamps. Legacy reports remain internal. No guest key or reporter
  access is minted. Provide a staffed contact for reporters and old links until a separately
  authorized redirect and identity verification path is in place.
* Personal owners map to the active Accounts subject. Team owners use `workspace/<workspace ID>`.
  Configure [live membership checks](support.md) before enabling Team access. Use the same issuer
  and subject namespace on both installations. A missing actor or an ambiguous owner stops import.
  An owner can see their current restriction reason and outstanding appeal. Prior appeal answers
  stay final. Reconcile overlapping copyright submissions and reports filed during an appeal
  separately before export. Inconsistent appeal dates or missing decisions block migration.
* A new epoch starts with cursor zero. Events retain global decision order, item IDs, versions,
  visibility, temporary status and exact timestamps. Positions are contiguous **within the new
  instance**. Keep old cursor values separate. Permanent hides retain their independent grounds.
  Temporary hides stay temporary. The final decision must agree with the source case.
* Original open, urgent, closure and appeal times are preserved. The new internal review clocks
  use the original reopening time, with urgent reports due at their existing urgent timestamp.
  The initial targets are 48 hours for routine matters and 24 hours for appeals and copyright.
  A pending appeal has its own clock. A surviving open case with no active report, for
  example after reporter erasure, retains any temporary hide and enters urgent review.
  Check every such case counted by `missingReports`. Have a reviewer assess legal deadlines
  separately. No dispatches are replayed. Overdue open work can raise alerts at worker startup.
* No grants, payment records, service credentials or operator settings are written. Review a
  subset of legacy `Operator:Subjects` as possible queue reviewers. The exporter checks they
  are active and have no workspace or reporter conflict for this product. Validate the
  actual grants and specialist qualifications independently. Support queues and providers
  still require separate explicit configuration in each deployment.

## Prepare and approve

1. Take restorable backups, stop intake and writers on every legacy replica, and drain report
   notifications and bug mail. Keep restrictions enforced and the fallback contact staffed.
   Stop queue consumers, cleanup jobs and Administration writers and workers. For Accounts
   supporting retirement, delegate access, identity and any enabled marketplace to Administration,
   remove legacy operator subjects, and enable `ProfileSupport` with separate service, owner
   and reviewer keys. Set `PublicOrigin` to the HTTPS Support origin, separate from the service
   origin. Set `FreezeLegacy=true`, `RetireLegacy=false` and leave `LegacyReceipts` empty.
   Keep older installations offline through the export. Independently inventory cases, open
   reports, appeals, evidence, temporary and permanent hides, effective IDs and versions,
   removed objects, global profile counts and the old decision cursor.
2. Use isolated, trusted hosts with Node.js 22.18+ or 24, PostgreSQL 17 `psql` and encrypted
   storage. No npm install is needed. Restrict access to process memory, database logs and
   temporary files. Keep each database credential on its own host using a local libpq service.
   The source needs SELECT on the selected fields and migration history. The target needs TEMP,
   SELECT, INSERT and permission to take exclusive locks on the seven moderation tables.
   Use a dedicated offline migration role, separate from applications. Disable tracing and query
   payload logging. The in-memory export and encrypted file are capped at 64 MiB. A larger scope
   requires reviewed tooling before proceeding.
3. Record the scope in a private `scope.json` on each host. Check the product, queue and exact
   `ItemKinds` against the approved deployment. Every source item kind in that product must
   be authorized. A source product cannot be split across targets with this tool. Keep the
   approved file and manifest outside the repository. An empty candidate list confers no access.
   Check all proposed reviewers against the source before granting them access. Reporter
   identities stay in Accounts, so this check also applies to later changes to the reviewer list.

```json
{
  "sourceDatabase": "accounts_snapshot",
  "targetDatabase": "administration_stage",
  "product": "example",
  "instance": "example-1",
  "kinds": ["post", "comment"],
  "profiles": "retain-accounts",
  "reviewerCandidates": []
}
```

Run from `tools/legacy-items` using absolute private paths. On the source host, generate
a one-time 32-byte key in a protected directory and export inside a read-only snapshot.

```sh
umask 077
openssl rand -out /secure/key.bin 32
PGSERVICE=legacy_snapshot node migrate.mjs export /secure/scope.json /secure/key.bin /secure/transfer.bin
```

Send the authenticated AES-256-GCM transfer through approved encrypted storage. Provide the
key separately through the operator's secret-delivery process. Verify the manifest digest by
an independent channel. The tool prints counts and a SHA-256 digest covering the scope,
schema pins, source records and mapped rows. No case text or secret is printed.
Keep the key private to its owner. Existing transfer files are never overwritten.

On the target host, verify offline and then rehearse the actual inserts in a transaction
that rolls back. Confirm that an empty result really means an empty source. A typo in an
otherwise valid product name can produce an empty scope.

```sh
node migrate.mjs verify /secure/scope.json /secure/key.bin /secure/transfer.bin
PGSERVICE=administration_stage node migrate.mjs rehearse /secure/scope.json /secure/key.bin /secure/transfer.bin
```

After comparing counts with the independent inventory and approving the exact digest, run
the following command **only against the intended frozen target**. Set `APPROVED_DIGEST`
to the reviewed value. A different or missing digest aborts.

```sh
PGSERVICE=administration_stage node migrate.mjs apply /secure/scope.json /secure/key.bin /secure/transfer.bin "$APPROVED_DIGEST"
```

The importer checks every staged and actual row in both directions under locks before commit.
An identical replay before activation is harmless. A changed reason, version, cursor, epoch,
dispatch, case edit or other difference blocks replay. The importer cannot merge deltas into
an active queue. A disconnect near commit requires reconciliation and an exact replay while frozen.

Only a successful `apply` prints a `receipt` object. Retain it with the signed-off manifest.
`Product` and `Instance` bind the approved mapping. `Digest` identifies the complete transfer.
`SourceRevision` is the lowercase SHA-256 of the UTF-8 lines
`Id|Revision|Hidden|State\n` sorted by ordinal legacy case ID, with lowercase booleans.
Accounts compares this revision with the frozen cases. It covers case metadata only, so
independently repeat the final export to a new private file with a new key and compare the
full digest before retiring the old system. Stop on any discrepancy.

## Check before enabling writes

Rebuild each consumer from the new epoch with existing hides still enforced. Compare every
effective restriction by kind, item ID, version and reason. Confirm that each instance reaches
the new head and acknowledges it, then test visibility and appeal handling for personal and Team
owners. Verify profile enforcement separately. Treat missing or broadened restrictions, new
unreviewed reports or conflicting authority as a stop condition. Keep earlier readers and
source data available until the complete rollout is approved.

On the Accounts release supporting retirement, supply the approved receipt objects unchanged
as `ProfileSupport:LegacyReceipts`, one per legacy product with cases, each with a distinct
instance. Switch `FreezeLegacy` off and `RetireLegacy` on together. Startup checks every
source product, unresolved global cases, agent holds and pending mail. The first successful
retirement pins the receipts and case fingerprints. Keep that configuration on later deployments.
If moving from the older schema, rehearse the Accounts upgrade in isolation and confirm the
source revisions still match before starting the upgraded service.

Before retirement and new writes, a failed reconciliation can return to the frozen source.
After retirement or any new write, preserve both histories and reconcile explicitly. The
retired database blocks reactivation of legacy moderation. Dispose of encrypted staging
copies and keys under the approved retention and hold policy.

## Test with synthetic data

Run `node --test mapping.test.mjs` for the pure mapping tests. For the integration test,
generate the four SQL files listed above using `dotnet ef migrations script 0 <migration-id>`
in each matched backend with its Infrastructure project and API startup project. Put the
generated schemas in an otherwise empty private directory. Use a fresh isolated PostgreSQL
container with no volumes and a local postgres socket. Each test creates and drops its own
pair of randomly named databases in the selected disposable container.

```sh
MIGRATION_TEST_CONTAINER=isolated-test-postgres MIGRATION_TEST_SCHEMAS=/secure/test-schemas node --test *.test.mjs
```

The integration test covers empty and nonempty transfers, scoped exclusion, conflicting
reviewers, corrupt and misdirected transfers, a wrong approval digest, temporary and restored
items, a pending appeal, evidence isolation, receipt generation, a large decision ID, rollback,
exact replay and rejection of missing migrations, physical schema drift and changed decisions.
