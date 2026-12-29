# Preserve and inspect evidence offline

[The evidence tool](../tools/evidence) runs on an isolated Linux workstation with Node.js 24
and no network services. Neither application serves the archive or accepts evidence uploads.
Keep evidence, keys, policy files, signatures, receipts and audit data outside all application
directories, build contexts, web roots and source repositories. Use synthetic data for rehearsal.

## Operating limits

* Obtain legal authority for the specific collection first. Follow the incident escalation
  procedure for suspected illegal or highly sensitive material. Do not collect, copy or preview
  prohibited content with this tool. The case should contain only a neutral inventory reference.
* Use a dedicated service account on encrypted storage. Restrict the master key, shell and process
  memory to the vault operator. The CLI checks approvals before each action. A person controlling
  the host and master key is trusted. Protect against host compromise with independent oversight,
  key custody, immutable storage and monitored access. Do not co-locate approvers' private keys.
* The tool holds one immutable object per evidence ID. No database credentials, account sessions,
  workspace APIs or live product lookups are used. Record all objects in a restricted case
  inventory outside the case system. A Support hold protects case records. An evidence hold
  independently protects the sealed object. Apply each required hold to all relevant records,
  copies and backups before allowing account erasure, workspace deletion or retention jobs.
* For an Ayrport review, use an authorized, minimal export of the exact reported public work
  version. The source reference is an opaque inventory token for that version. Never link out,
  load a private Studio project, run a game, evaluate scripts, fetch external resources or
  render HTML. Only approved UTF-8 text up to 64 KiB supports inspection. An authorized
  opaque exhibit up to 16 MiB can be preserved without any preview or export path.

## Provision

Choose three independent, trusted mount points. Require local ownership by the service account
and permissions 0700 on directories and 0600 on files. Use absolute canonical directory paths.
Use separate durable and append-only storage for receipts, independently protected from ledger
rollback. The ledger needs exclusive file creation and removal of transient lock files.
Back up the master key separately under dual custody before sealing anything. The following
example assumes new empty paths and a private key directory.

```sh
umask 077
export EVIDENCE_STORE=/vault/objects
export EVIDENCE_LEDGER=/audit/events
export EVIDENCE_RECEIPTS=/witness/receipts
export EVIDENCE_MASTER_KEY=/keys/evidence-v1
mkdir -m 700 "$EVIDENCE_STORE" "$EVIDENCE_LEDGER" "$EVIDENCE_RECEIPTS"
openssl rand -out "$EVIDENCE_MASTER_KEY" 32
```

Generate one unique Ed25519 key pair per approver on that person's own secure signing host.
Protect the private key with host security and encrypted storage. Share only the base64 public
key and verify the fingerprint through an independent channel.

```sh
umask 077
openssl genpkey -algorithm Ed25519 -out /private/signer.pem
openssl pkey -in /private/signer.pem -pubout -outform DER | openssl base64 -A
```

Distribute a reviewed, read-only copy of `policy.json` to the vault and signing hosts. Replace
the placeholders with the appropriate public keys. Use unique pseudonymous approver IDs.
Assign distinct people to the three roles. The tool rejects reused public keys. A policy
change invalidates outstanding requests. Preserve prior public policies for audit.

```json
{
  "instance": "ayrport",
  "actors": [
    { "id": "review-1", "role": "reviewer", "publicKey": "REPLACE" },
    { "id": "custody-1", "role": "custodian", "publicKey": "REPLACE" },
    { "id": "legal-1", "role": "legal", "publicKey": "REPLACE" }
  ]
}
```

Use a separate private `case.json` for each exhibit. Use the actual case UUID, a fresh
evidence UUID and a stable opaque source reference. Keep this scope unchanged throughout
the exhibit's lifetime. All references in commands are short opaque identifiers, never
descriptions, names, contacts, URLs, keys or evidence content.

```json
{
  "instance": "ayrport",
  "caseId": "a863caea-2167-44ef-b8ab-617dfaba059a",
  "evidenceId": "0cc49f41-d250-4391-b2f2-472ec93afe3f",
  "sourceRef": "public-work-revision-101"
}
```

## Request, sign and execute

Run commands from `tools/evidence`. Use private external paths for the files, represented here
by `$P`. Set `REVIEW_AT` to an approved future UTC date with milliseconds such as
`2027-02-01T00:00:00.000Z`, within 366 days. Review clocks on all hosts must agree.

```sh
node evidence.mjs prepare "$P/policy.json" "$P/case.json" "$P/request.json" initial seal intake-101 text "$REVIEW_AT" "$P/exhibit.txt"
```

Give the private request to the two required independent signers. Each must review its exact
case, source version, evidence ID, purpose reference, action, parameters, expiry and prior
receipt. For sealing, verify the SHA-256 digest against the authorized collection record.
Sign only if the actor has current authority for the specific case, no conflict and a recorded
basis. Private requests and signatures must be kept off ticketing systems. Each signer runs
one command locally without vault access.

```sh
node evidence.mjs sign "$P/policy.json" "$P/request.json" custody-1 /private/signer.pem "$P/custody.sig"
node evidence.mjs sign "$P/policy.json" "$P/request.json" review-1 /private/signer.pem "$P/review.sig"
```

Return the signatures over the approved private channel. Execute within 15 minutes of preparing
the request. Only sealing takes a final exhibit path. The bytes must match the signed digest.
The tool never alters the source file. Dispose of staging copies according to the approved
preservation process after verifying storage.

```sh
node evidence.mjs execute "$P/policy.json" "$P/case.json" "$P/request.json" "$P/custody.sig" "$P/review.sig" "$P/exhibit.txt"
node evidence.mjs status "$P/policy.json" "$P/case.json"
```

Keep the returned head digest with the independent custodian. For each subsequent action,
verify `status` against the latest independent receipt and replace `initial` with the
confirmed digest. Use new request and signature filenames. Each successful action advances
the head. A second use or an intervening action makes a signed request stale.

| Arguments after the confirmed head | Required signatures | Effect |
| --- | --- | --- |
| `preview review-102` | Custodian and reviewer | Audits before displaying a clipped, escaped text line on a private TTY |
| `hold order-103` | Custodian and reviewer | Adds a distinct indefinite hold, including after the review date |
| `release release-104 order-103` | Custodian and legal | Releases only the named hold under separate documented authority |
| `renew review-105 <new-UTC-date>` | Custodian and legal | Extends the review date following a documented review |
| `dispose disposal-106` | Custodian and legal | After expiry and release of every hold, commits a tombstone and removes the local wrapped key and ciphertext |

Never record terminal content, pipe output to logs, share a preview or paste it into a ticket.
The preview is limited to 4,096 UTF-16 code units with escaped controls, non-ASCII and HTML
characters. It cannot display an opaque exhibit or an expired record. Expiry triggers review,
with no automatic deletion. Before disposal, obtain legal clearance across the full inventory.
Complete any required backup disposal separately.

## Monitoring and restore

Review private `status` results daily and after each access. Check pending reviews, the active
hold list, signed action receipts, denied attempts and the storage state. Reconcile actor IDs,
purpose references and approval digests with independently retained authorizations. Investigate
unrecognized access, missing receipts and any unexpected preview immediately. Host auditing
must also cover malformed invocations, storage failures, key access and process execution.
Send only redacted operational alerts. There is no automated notification service in this tool.

AES-256-GCM binds the ciphertext, wrapped object key and encrypted audit entries to the exhibit
scope. Independent receipts commit the encrypted event chain. The service checks the chain,
writes durable events and requires a new receipt before releasing preview text or disposing
of an object. Restore storage and the ledger against the latest independent receipts. Never
roll the receipt store back with the archive. A hold and a disposal tombstone both survive
restoring older object copies. Quarantine any objects restored after disposal and apply the
documented backup disposal policy.

A mismatched receipt, failed authentication, missing object, orphan file or abandoned lock
requires incident review. Stop access, preserve the affected stores, reconcile the signed
requests with the independent receipts and restore a verified consistent snapshot before
resuming. Never bypass a hold by starting a replacement inventory. Run
`node --test evidence.test.mjs` for the isolated synthetic tests.
