# Verify an Administration restore

Use this drill before a cutover and after a storage, identity, schema or backup change.
Keep records of the exercise, recovery point, elapsed time, acceptable loss and accountable
approver in restricted incident storage. A matching digest verifies the restored Administration
database at a particular checkpoint. It cannot establish that the original decisions were
correct, that a backup is current, or that another system is at the same checkpoint.

A sole operator can perform this drill and record the decision. Use a separate authenticated
session to pin the checkpoint in restricted, tamper-resistant storage outside the restored
database. Retrieve that record independently of the copy under test. Record who ran the drill,
the exact releases and any exceptions. Describe it as an operator rehearsal. It provides no
independent assurance. If your organization requires a second custodian, follow that process.

## Capture a checkpoint

1. Authorize a maintenance window. Post an independent urgent contact route. Freeze writes at
   the source, including public submissions, issuer jobs, importers, provider callbacks, commands,
   notification workers, polling and projection acknowledgements. Drain in-flight work and
   account for reports received during the freeze. Verify that no writer can restart.
2. Record immutable image and configuration versions, migration versions, key versions, release
   epoch and provider cursors. Coordinate the same point for Accounts, product databases, issuer,
   receipt stores, protected evidence, relay deduplication records and any financial journals.
   Keep holds and approved retention schedules intact. Retain both the prior recovery point and
   required decryption keys under separate controls.
3. Use a trusted host, Node 22 or later, PostgreSQL 17 client and a private libpq service file
   with a read-only role, TLS certificate verification and a protected password source. Do not put
   a connection string in the command, evidence or CI logs. Select a dedicated UTF-8 PostgreSQL
   17 database. The role needs CONNECT, USAGE on schema public, and SELECT on all eleven tables. Reserve time and temp space
   for a full scan and sort of each. Allow five minutes per statement and ten minutes overall.
4. While the freeze remains in force, capture the reference, take an encrypted managed backup
   or protected logical dump, then verify the still-frozen source against the reference.
   Use the separately authenticated custodian session to pin the printed digest alongside the backup ID
   and freeze interval. Store the manifest in protected storage. It contains table digests and
   sensitive counts. The tool refuses to overwrite an existing file.

```sh
umask 077
export PGSERVICE=operations_frozen
node tools/recovery/verify.mjs capture /restricted/checkpoint.json
# Read the independently recorded digest into PIN on the recovery host.
node tools/recovery/verify.mjs verify /restricted/checkpoint.json "$PIN"
```

For continuous recovery, restore a **specific** checkpoint with a matching reference.
An earlier backup can still pass its own check. Reconcile subsequent maintenance intake,
access revocations, completed deletions and holds before returning to service.

## Restore without side effects

1. Restore into a newly provisioned isolated database with outbound delivery and provider calls
   blocked. Keep operator, support and worker processes stopped. Use an approved restore tool
   with error-stop behavior. Verify ownership, extension allowlist, roles, grants and network
   policy separately. Never restore an untrusted dump. Run this check before migrations or
   repairs. Use the verifier from the captured release.
2. Select a second read-only service. Verify the expected backup ID and pin independently.
   Preserve exact manifest bytes in a private regular file with mode 0600.

```sh
PGSERVICE=operations_isolated node tools/recovery/verify.mjs verify /restricted/checkpoint.json "$PIN"
```

3. Stop on any failure. Check service selection, timeouts, schema, permissions and the recovery
   point. Preserve the original evidence. Do not regenerate a reference from the restore.
   On success the command prints a single confirmation. The tool checks the pinned migration
   chain and schema, computes a digest over every row of each table in one repeatable-read
   snapshot, and includes counts for held cases, open clocks, undelivered notices, unfinished
   commands and feeds with outstanding decisions. The checks assume a trusted database engine
   and snapshot host. They do not cover role grants, the private evidence vault or external stores.
4. Reconcile outstanding commands against provider receipts **by original request ID** before
   retrying. Confirm feed epochs and positions including acknowledgements at both ends, pending
   notices against relay receipts, and privacy deadlines and preservation against the external
   register. Resolve ambiguous payments with Finance. Never release queued messages or replay
   financial operations solely because the restored database shows a pending record.
5. Have the recovery owner record discrepancies and approve or reject reopening. On approval,
   verify issuer, operator grants, routing and a synthetic delivery with external side effects
   disabled. Resume intake and background work in controlled stages. Monitor overdue clocks,
   backlog and duplicate receipts. For a drill, destroy the isolated copy under the applicable
   retention rules and leave live routing untouched.

## Maintain the drill

CI runs `node --test tools/recovery/restore.test.mjs` with the compiled Release API and a
disposable `RECOVERY_TEST_CONTAINER` running the PostgreSQL 17 image on loopback. This creates
two random test databases, runs migrations, inserts synthetic records, uses pg_dump and
pg_restore, checks matching and divergent snapshots and drops only those test databases.
Without a container the test is skipped. To use a generated migration script instead, set
`MIGRATION_TEST_SCHEMAS` as in the [migration tests](migration.md).

When changing the model, review every table, update the migration adapter's pins and tests,
and regenerate the schema digest against a newly migrated **empty** database. Run
`tools/recovery/schema.sql` with search_path set to pg_catalog using psql -XqAtw.
Hash the single output line as UTF-8 without its trailing newline. Independently review the
definitions and changed digest before accepting them. Run the drill on the release image.
