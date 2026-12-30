# Deliver private Support alerts

The [standalone relay](../tools/relay) is opt-in. It accepts private dispatches from
[Support](support.md), sends one message over authenticated SMTP with implicit TLS and
keeps a local SQLite receipt per notice. A successful dispatch means the SMTP server
accepted a message. Check bounces, human acknowledgment, enforcement and any required
legal notices separately. The relay has no account, case database or public site access.

Accounts can take the relay's place. It accepts the same dispatches at
`/internal/support/v1/{instance}/notices` and sends the emails with its own provider. Its
settings are in the Accounts guide. Use one of the two, never both.

## Run the offline drill

Use Linux, Python 3.11+ with SQLite and OpenSSL. Run this command from the repository root.

```sh
python3 -B -m unittest discover -s tools/relay -p 'test_*.py' -v
```

The drill creates a temporary TLS certificate, synthetic mailboxes and ephemeral listeners
on loopback. It exercises authenticated SMTP delivery, concurrent dispatch, restart,
conflicting IDs, bounded retries, ambiguous delivery, applicant and owner approvals,
urgent, deputy and specialist routing, the day 90 boundary and reconciliation after expiry.
All domains end in `.invalid`.
No test needs live credentials, a real mail server or an external connection.

## Prepare a private deployment

1. Use one dedicated OS account and one listener per installation. Keep the code read-only.
   Place SQLite on encrypted, persistent local storage with working file locks and durable
   sync. Use a private state directory owned by the service. Do not share it between hosts.
   Create an empty directory with mode 0700 and initialize **once** on a new installation.
   Restore the original ledger for a replacement or recovery.
2. Configure an authenticated SMTP submission account with implicit TLS, a trusted server
   certificate and a dedicated sender. The relay requires TLS 1.2 or later. Configure
   outbound restrictions, authenticated sender DNS, bounce monitoring and mail retention
   with the approved mail provider. Allow outbound connections only to that provider.
3. Generate a unique 32-byte secret and encode it as single-line Base64. Use that value
   for the private worker's `Support.DispatchKey` and the relay's `dispatchKey`. Mount the
   private JSON configuration as a regular file with mode 0600. Keep it out of source
   control, command arguments and logs. Substitute all placeholders and register every
   instance explicitly, including any general queue.

```json
{
  "dispatchKey": "<private Base64 dispatch key>",
  "smtp": {
    "host": "smtp.example.invalid",
    "port": 465,
    "sender": "support@example.invalid",
    "username": "<SMTP account>",
    "password": "<SMTP application password>"
  },
  "queues": {
    "demo": {
      "duty": "duty@example.invalid",
      "emergency": "oncall@example.invalid",
      "deputy": "deputy@example.invalid",
      "specialist": "specialist@example.invalid",
      "response": "followup@example.invalid",
      "privacy": "privacy@example.invalid"
    }
  }
}
```

Run these commands from the repository root as the dedicated account. Supervise the
listener, restart it after settings changes and retain the same state across upgrades.

```sh
umask 077
mkdir -m 0700 /var/lib/support-relay
python3 -B tools/relay/relay.py /var/lib/support-relay init
python3 -B tools/relay/relay.py /var/lib/support-relay serve /run/private/relay.json --port 8097
```

Set `Support.DispatchUrl` to the exact private HTTPS address, for example
`https://relay.internal.example.invalid/dispatch`. Terminate TLS at a trusted, same-host
reverse proxy that only accepts traffic from the private worker. Bind the backend to its
default `127.0.0.1`. Allow only `POST /dispatch`, reject bodies over 2048 bytes, buffer and
dechunk the request and pass a single `Content-Length`. Bound header and body read times.
Disable redirects, proxy retries and request logging. Preserve the `X-Dispatch-Key` and
`Idempotency-Key` headers. Keep the listener, proxy, state, approvals and secrets away
from browsers and public ingress. Never reuse the dispatch key for SMTP or approvals.

The relay accepts only the worker's six JSON fields `id`, `caseId`, `instance`, `revision`,
`topic` and UTC `createdAt`. The notice UUID must equal the idempotency header. Conflicts
return 409. Invalid fields, unknown queues or topics and clock skew over five minutes
into the future fail closed. The relay checks authenticated notices against the ledger
before applying the 90-day age limit for sending new mail. Inventory an older backlog
with the duty reviewer before enabling dispatch. Synchronize both clocks.

## Route and monitor

| Destination | Topics |
| --- | --- |
| duty | routine, reply |
| emergency | urgent and every supported overdue clock, including appeal and the seven duty deadlines |
| deputy | deputy |
| specialist | specialist, appeal |
| privacy | processor-review, correct-contact, withdraw |
| response | response requiring restricted follow-up |

Staff mail contains the role, instance, case ID, revision and time. Reasons, categories,
contacts, user identities and thread content stay out of the alert. Restrict each mailbox to
authorized staff for that instance. Route replies and triage to staff cleared to see this
metadata across the queue. Use separate on-call and deputy participants with active paging
and coverage for all relevant specialist duties. Test alerts through both channels.
The case desk enforces access to the actual work. A reviewer acknowledges a page by acting on
the case, or with **Assign to me**. Administration schedules a deputy page after five minutes without either.

Keep **response** staffed by a restricted team. Replies remain in the portal. Absent an
approved contact, the relay sends a follow-up task to this mailbox. The responder checks
the intended audience, verifies authority and address, arranges any required separate
notice, and records the outcome in the case. Monitor this mailbox against the shortest
applicable deadline. Its acceptance counts as completed relay transport even when the
customer has yet to receive a notice.

For both manual follow-up and signed approvals, use the staff-only history in the private
case desk or `GET /api/cases/{id}`. Match the instance and case ID. Find the exact
`messages[].revision` from the response notice and confirm that message has
`author` equal to `operator`. Follow its historical `messages[].audience` value of
`applicant` or `owner`. Never infer a past audience from `replyAudience`, current case
state or the latest message. A later appeal may have changed the intended recipient.
If the record is missing, ambiguous, internal or redacted, stop and escalate privately.

## Optional approved recipient directory

Use the [local resolver](../tools/relay/resolver.py) only if a trusted contact authority
can independently verify the exact response recipient before dispatch. Add a top-level
`resolver` object to the relay settings with `directory` set to an absolute private directory
and `key` set to a separate 32-byte Base64 approval secret. Mount the directory read-only
for the relay, with mode 0700 and regular approval files at 0600. Give the approval authority
a separate writable view and a private file containing the same approval key.

The authority must check the exact instance, case, outgoing revision and recipient audience
against the authorized case record. Verify the current applicant or owner, including current
Team ownership, and mailbox control through a trusted source. Guest-supplied contact text
and privacy case verification alone are insufficient. When uncertain, leave the approval
absent. The tool signs an operator attestation. It cannot independently verify a mailbox.

Place a private approval request outside the repository using this shape.

```json
{
  "instance": "demo",
  "caseId": "fa59eb8f-a925-4137-b8b0-76d33d35197c",
  "revision": 3,
  "audience": "owner",
  "email": "verified@example.invalid"
}
```

`audience` must be `owner` or `applicant`. Supply the record through stdin on the trusted host.

```sh
python3 -B tools/relay/resolver.py /run/private/approvals /run/private/approval.key < /run/private/approved.json
```

The signer creates one HMAC-authenticated record for that exact instance, case and revision
and refuses to overwrite it. The resolver accepts it for five minutes for a response only.
The generic prompt directs members to sign in and guests to use the case ID and private
key on their receipt. The email supplies no case ID, private key, case content or portal link.
A missing, stale, invalid or unreadable approval routes to the restricted team. A late approval
cannot trigger another send after acceptance. Remove approvals upon revocation and after the
window, and clear the input immediately under the agreed retention policy. Use protected
ephemeral storage and exclude the directory from backups.

## Retry and recovery

Administration retains failed deliveries. Each retry reuses the same ID. The relay returns
204 after durably recording SMTP acceptance, or on an identical replay of a confirmed
receipt, including one confirmed by an operator after reconciliation.
It permits one active claim and up to six automatic attempts. Explicit SMTP refusal or a
pre-send failure returns 503 with local delays of 30, 60, 120, 240 and 480 seconds before
another attempt. Network operations have two-second socket timeouts. A worker timeout can
occur earlier than relay completion. The next request reads the receipt.

Review pending notices alongside `GET /api/cases/health`, unacknowledged pages, inbox lag
and bounces. Alert independently on transport failure. The local command prints the oldest
100 unsent receipt IDs, states, attempt counts and last change times as Unix seconds.

```sh
python3 -B tools/relay/relay.py /var/lib/support-relay pending
```

If SMTP acceptance becomes ambiguous, the relay leaves the receipt `uncertain` and stops
automated sends. Stop the listener, verify there is no active send and reconcile the
provider's receipt by the Message-ID `<notice-uuid@sender-domain>`. Document the reviewer,
evidence and decision. For an uncertain or exhausted notice, use exactly one of these
commands after verifying the outcome. Restart the listener and check the next worker pass.

```sh
python3 -B tools/relay/relay.py /var/lib/support-relay reconcile "$NOTICE_ID" sent
python3 -B tools/relay/relay.py /var/lib/support-relay reconcile "$NOTICE_ID" retry
```

Use `sent` only for confirmed acceptance and `retry` only after ruling out prior delivery.
Escalate unknown results through a separate staffed channel.

### Notices older than 90 days

An authenticated exact replay of a retained `sent` receipt returns 204 without another
send. A conflicting payload still returns 409. An ambiguous send remains `uncertain`
for review. A previously unseen or undelivered old notice enters `expired` with its
original ID and digest. The relay returns 400 and makes no SMTP attempt.

For `expired`, stop the listener and reconcile the notice ID with the authorized outbox
record, provider receipts and staff records. If delivery was missed, arrange the required
manual delivery through a verified channel and document acceptance first. Run the
`reconcile "$NOTICE_ID" sent` command above only after confirming acceptance.
The relay refuses `retry` for expired records. Restart the listener so the worker can
receive 204 for that exact payload. Keep unresolved entries open and escalate them.

The ledger contains notice IDs, payload digests, states, counts and times. Completed
receipts age out on a later new claim after 90 days plus five minutes without a matching
acknowledgment. Open receipts remain for reconciliation. Preserve consistent ledger backups
and verify any gap against the SMTP provider before resuming. Never initialize a fresh
ledger to bypass a failure.
