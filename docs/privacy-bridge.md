# Check processor fulfillment

The optional [private gateway](../tools/privacy) connects a [Support queue](support.md)
to a reviewed HTTPS processor adapter. Administration can ask for status only. A separate
local command can ask an approved processor to prepare an access report inside its own
system. The gateway has no operation for data delivery, deletion, account changes or hold
release. Keep those decisions and any manual work under independent control. Route
`account-deletion` directly to the native Accounts verification endpoint.

## Rehearse first

Use Linux with Python 3.11+, SQLite and the OpenSSL command. From the Administration root run

```sh
python3 -B -m unittest discover -s tools/privacy -p 'test_*.py' -v
```

The drill uses synthetic records, ephemeral loopback servers and a temporary TLS certificate.
It checks network authentication, scoped approvals, expiry, revocation, disabled execution,
retries across restarts, conflicting bindings, receipt validation and blocked redirects.
No live vendor or identity service is involved.

## Register one route per instance and processor

Run one gateway per installation under a dedicated account. Use a durable, encrypted local
volume with file locking and synchronous writes for the ledger. Keep approvals on a separate
protected volume with an operator-writable view and a read-only view for the gateway.
Use absolute directory paths with mode 0700 and private regular files with mode 0600.
Store independent 32–64 byte random keys encoded as single-line Base64 outside source
control. Replace the placeholders in this example configuration.

```json
{
  "approvalDirectory": "/run/private/approvals",
  "approvalKey": "<approval signer secret>",
  "routes": [{
    "instance": "north",
    "processor": "archive",
    "key": "<Administration to gateway secret>",
    "origin": "https://processor.internal.example.invalid",
    "adapterKey": "<gateway to adapter secret>",
    "allowPreparation": false
  }]
}
```

Register `archive` in the private queue's `Processors`. Add an entry to its `Receipts`
with `Processor` set to `archive`, `Origin` set to the **gateway's private HTTPS origin**
and `Key` equal to this route's `key`. Assign authorized specialists. The gateway's
`origin` identifies the upstream processor adapter. Use a reviewed hostname with an
optional port and no credentials, trailing slash, path, query or fragment. Restrict
outbound traffic to approved adapter addresses. Keep these settings off the public site.

```sh
umask 077
mkdir -m 0700 /var/lib/privacy-gateway
python3 -B tools/privacy/gateway.py /var/lib/privacy-gateway init
python3 -B tools/privacy/gateway.py /var/lib/privacy-gateway serve /run/private/gateway.json
```

Initialize once. Restart with the same ledger after secret rotation. Put a same-host
TLS reverse proxy in front of `127.0.0.1:8098`. Allow only the private Administration
service and the exact status routes. Disable retries, body and header logging and redirects.
Bound request time, buffer requests up to 512 bytes, dechunk them and supply one
`Content-Length`. Synchronize gateway and approval clocks.

## Approve the exact work

1. A specialist verifies identity, scope, representation and authority through independent
   records. Confirm the processor was assigned at verification. Use the historical
   verification revision from the private case history. A later reply changes the case
   revision. Never substitute that later value.
2. A second authorized reviewer checks preservation requirements, denials, withdrawals,
   current holds and the specific processor record. Record the decision, reviewer, basis
   and any exclusions in restricted evidence storage. On a hold, denial or missing proof,
   withhold or revoke the approval, pause work at the processor and escalate to the custodian.
   The gateway cannot discover new holds by itself. Check again immediately before execution.
3. Obtain a processor-issued random work reference of 16–96 ASCII letters, digits,
   hyphens or underscores. Use a separate opaque evidence reference. Never enter a subject,
   name, email address, customer identifier, case text, form answers, URL or credential.
   Prepare a private approval file as follows.

```json
{
  "instance": "north",
  "processor": "archive",
  "caseId": "64e70910-7d40-4615-91f5-7b689b78f1ad",
  "verificationRevision": 7,
  "operation": "check-fulfillment",
  "reference": "x7S0WpdNq1FmQnLj4QFfPQ",
  "evidence": "review-37",
  "origin": "https://processor.internal.example.invalid",
  "execute": false,
  "holdCleared": true
}
```

On the trusted approval host, use a separate file containing the approval key.

```sh
python3 -B tools/privacy/approval.py /run/private/approvals /run/private/approval.key < /run/private/review.json
```

The signer refuses to overwrite an existing approval. It prints the filename of the signed
mapping. The operator attests to the approvals and hold checks. The program verifies the
signature, scope and five-minute lifetime. Revoke access by removing the mapping. Remove
expired inputs under the retention policy and keep the independent decision record.
Renew only after repeating the checks. Except for the approved preparation to final
check transition below, changes to the origin, operation or reference for
an existing assignment fail closed. Stop and reconcile any error with the case owner.
Never reset the ledger to change the binding.

## Status and optional execution

The gateway accepts authenticated JSON `POST /internal/privacy/v1/north/archive/status`
with header `X-Processor-Key` and exactly two fields, `caseId` and `verificationRevision`.
A 200 response echoes both, includes the path values `instance` and `processor` and adds `status` and `receipt`. Only `fulfilled` has a receipt.
A missing, stale, incorrect or revoked approval returns `failed`. Treat a failed or
pending result as unresolved. Escalate before applicable deadlines.

By default use `check-fulfillment` to observe independently authorized work. For an
adapter that supports preparing an access report, review the adapter's isolation and
idempotency guarantees before setting `allowPreparation` to true. The signed approval
must specify `prepare-access-report` and `execute: true`. Supply a separate scope file
containing only the first four fields in the approval example. Run the following command
locally after checking the hold and operator evidence again.

```sh
python3 -B tools/privacy/gateway.py /var/lib/privacy-gateway execute /run/private/gateway.json < /run/private/scope.json
```

Check subsequent status through Support. A completed preparation proves only that
the specified report was prepared. Review it and arrange authorized delivery separately.
Never count preparation as proof of delivery, deletion or full case completion.

## Adapter contract and recovery

Implement or configure the vendor-side adapter before activation. It must accept HTTPS
POSTs at `/internal/privacy-adapter/v1/{processor}/status` and, only when approved,
`/internal/privacy-adapter/v1/{processor}/execute`. Authenticate the route's
`X-Adapter-Key`. The exact JSON fields are `requestId` (random 32-character lowercase
hex), `operation` and `reference`. No case or customer identifiers cross this boundary.
A status check must never initiate work. Execution also supplies `Idempotency-Key` equal
to `requestId`. Persist that key atomically with the authorized job. Return the previous
result for duplicates and reject conflicting payloads.

The adapter must return HTTP 200 JSON within 2048 bytes, echoing all three fields
exactly and adding only `status` (`pending`, `failed` or `fulfilled`) and `receipt`.
Use null for incomplete work. Fulfillment requires an opaque receipt of 1–96 ASCII
letters, digits, underscores or hyphens. The gateway returns a fingerprint of that proof
and request ID to Administration. Keep the original evidence at the processor.

Socket timeouts are two seconds. A 20-second lease prevents concurrent attempts. Respect
the five-second polling interval and exponential failure delays of 10–300 seconds.
The local command permits up to five execution attempts, preserving the same request ID
across restarts. A pending execution is followed by inquiries. After ambiguous acceptance,
check processor records before a retry. Escalate exhausted attempts and conflicting
evidence for independent resolution. The ledger retains scope and binding hashes,
request IDs, outcomes, receipt fingerprints and retry state. Back it up consistently,
restrict access, review retention and holds, and reconcile any restored gap against
vendor receipts before reopening work.

A successful preparation is journaled as `prepared` and returned to Support as
`pending` without a receipt. After independently verifying actual delivery or another
approved disposition, replace the preparation approval with a new
`check-fulfillment` approval for the same instance, case, revision, processor, origin
and reference. This issues a separate read-only inquiry with its own adapter request
ID. Require the adapter to certify final disposition independently. A prepared file
alone cannot satisfy that inquiry.
