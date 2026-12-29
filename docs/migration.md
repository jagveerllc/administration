# Move legacy item decisions from Accounts

This offline tool handles **one Accounts product and one empty Administration queue** at a time.
It works with Accounts through `20261226185613_UrgentReports` and Administration through
`20261229063948_ReportReceipts`. Use the same reviewed revision of [the tool](../tools/legacy-items)
at both ends. The latest migration ID must match each pin. Restore the matching backup to an isolated
database for rehearsal. A different release needs a reviewed adapter and a fresh rehearsal.

## Scope and boundaries

* Accounts remains authoritative for global profiles, profile clearances, workspace membership
  and account status. Keep this authority and its visibility feed in service. An item import
  alone cannot authorize a cutover that would drop global restrictions.
* The export reads selected case metadata, decisions, report categories and reasons, appeals
  and the minimum identity joins for ownership, prior decision makers and conflict checks.
  No email, reporter identities, public links, snapshots, images, mailbox, authentication
  material or unrelated product content is transferred. Preserve the authorized source archive,
  evidence and any legal holds separately before changing services. This tool never deletes
  source data or automatically releases a hold.
* A legacy case becomes one case. Its prefixed ULID maps losslessly to a UUID by preserving all
  128 bits. The internal timeline retains the legacy case ID, revision, report and decision IDs,
  reasons, versions and timestamps. Legacy reports remain internal. No guest key or reporter
  access is minted. Provide a staffed contact for reporters and old links until a separately
  authorized redirect and identity verification path is in place.
* Personal owners map to the active Accounts subject. Team owners use `workspace/<workspace ID>`.
  Configure [live membership checks](support.md) before enabling Team access. Use the same issuer
  and subject namespace on both installations. A missing actor or an ambiguous owner stops import.
  An owner can see their current restriction reason and outstanding appeal. Prior appeal answers
  stay final. Unresolved overlapping copyright submissions require individual legal review.
* A new epoch starts with cursor zero. Events retain global decision order, item IDs, versions,
  visibility, temporary status and exact timestamps. Positions are contiguous **within the new
  instance**. Keep old cursor values separate. Permanent hides retain their independent grounds.
  Temporary hides stay temporary. The final decision must agree with the source case.
* Original open, urgent, closure and appeal times are preserved. The new internal review clocks
  use the original reopening time, with urgent reports due at their existing urgent timestamp.
  The initial targets are 48 hours for routine matters and 24 hours for appeals and copyright.
  Have a reviewer assess legal deadlines separately. No dispatches are replayed. Overdue open
  work can raise alerts when the worker starts.
* No grants, payment records, service credentials or operator settings are written. Review a
  subset of legacy `Operator:Subjects` as possible queue reviewers. The exporter checks they
  are active and have no workspace or reporter conflict for this product. Validate the
  actual grants and specialist qualifications independently. Support queues and providers
  still require separate explicit configuration in each deployment.

## Prepare and approve

1. Freeze legacy moderation writes and queue consumers after taking restorable backups.
   Keep existing restrictions enforced and the public intake fallback staffed. Stop Administration
   writers and workers. Record the old decision cursor and independently inventory cases, open
   reports, appeals, hidden items, temporary hides and effective IDs and versions, including any
   removed objects. Preserve separate global profile counts.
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

## Check before enabling writes

Rebuild each consumer from the new epoch with existing hides still enforced. Compare every
effective restriction by kind, item ID, version and reason. Confirm that each instance reaches
the new head and acknowledges it, then test visibility and appeal handling for personal and Team
owners. Verify profile enforcement separately. Treat missing or broadened restrictions, new
unreviewed reports or conflicting authority as a stop condition. Keep earlier readers and
source data available until the complete rollout is approved. Revert to the frozen source
before accepting new writes if reconciliation fails. After a new write, preserve both histories
and reconcile explicitly before any rollback. Dispose of encrypted staging copies and keys
under the approved retention and hold policy.

## Test with synthetic data

Run `node --test mapping.test.mjs` for the pure mapping tests. For the integration test,
generate `source.sql` and `target.sql` using `dotnet ef migrations script 0 <migration-id>`
in each matched backend with its Infrastructure project and API startup project. Put the
generated schemas in an otherwise empty private directory. Use a fresh isolated PostgreSQL
container with no volumes and a local postgres socket. The test creates two randomly named
databases inside the selected disposable container. Remove the whole container after testing.

```sh
MIGRATION_TEST_CONTAINER=isolated-test-postgres MIGRATION_TEST_SCHEMAS=/secure/test-schemas node --test *.test.mjs
```

The integration test covers empty and nonempty transfers, scoped exclusion, conflicting
reviewers, corrupt and misdirected transfers, a wrong approval digest, temporary and restored
items, a pending appeal, a large decision ID, rollback, exact replay and drift rejection.
