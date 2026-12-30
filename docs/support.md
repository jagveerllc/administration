# Support deployment and verification

Run two separate processes from one image. Only the Support process may have a public origin.
The operator process alone has provider keys and case review permissions. Use a dedicated database
per installation. Both processes use its case tables. Back up that database and test restores before
accepting submissions. The example Compose database user is for local trials. In production use
separate restricted logins, an independent migration role and protected connections.

## Private configuration

Apply the migrations from [self-hosting](self-hosting.md) before either process starts. Add this
top-level section alongside `Administration` in the private registration. Use actual issuer subjects.

```json
{
  "Support": {
    "Enabled": true,
    "Public": false,
    "FallbackEmail": "help@example.org",
    "Queues": [{
      "Id": "north",
      "Name": "North bulletin board",
      "Reviewers": ["reviewer-a", "reviewer-b"],
      "Specialists": ["reviewer-a", "reviewer-b"],
      "Custodians": ["reviewer-a", "reviewer-b"]
    }]
  }
}
```

Reviewers see ordinary cases. Specialists can also see privacy, safety and legal cases. Custodians
may hold or release records, and the console tells them when notices or decisions don't arrive. Both lists must be subsets of reviewers.
A reviewer cannot act on a personal case or decide the appeal of their own decision. During an
appeal the original reviewer has no actions. After the independent decision they may manage a
hold if they are a custodian and propose restoration if they are a specialist. They still cannot
approve restoration. So an installation needs at least two eligible specialists, independent custody
coverage for open appeals and an escalation contact, unless
[one person runs it](#when-one-person-runs-the-installation). Require recent MFA for actions. For Team content, set private
`Support.Review` with the Accounts HTTPS `Origin`, `InstanceId` and a separate Base64 `ReviewerKey`
matching `ProfileSupport:ReviewerKey`. Missing configuration, an unavailable membership service
or current membership withholds Team cases from that reviewer. Check other conflicts manually.

### When one person runs the installation

`Support.SoleReviewer` lets the only reviewer decide everything: appeals of their own decisions, restorations that they proposed,
and cases about their own content or Teams. The process refuses to start with it when the queues name more than one reviewer, so
adding a second person brings the independent review back. The case history still names who decided what. Name that person as
reviewer, specialist and custodian of every queue. They get no second alert as a deputy. Turn it off as soon as someone else can
review.

## Public configuration

Copy [the public example](../examples/support.json) to `secrets/support.json`. Match the private
queue IDs, names, issuer and source URL. Use an actively monitored mailbox. Leave out providers,
reviewer lists, dispatch settings, retention and item keys. The public site ignores them. `Support.TermsUrl` and
`Support.PrivacyUrl` are linked at the foot of both sites. The privacy policy should say what Support keeps and for how long. For optional member history, configure
the [dedicated client](../identity/README.md#optional-support-sign-in). For Team appeals add
`Support.Ownership` with an HTTPS `Origin` for Accounts, `InstanceId` and a unique Base64
`OwnerKey` matching Accounts `ProfileSupport:OwnerKey`. Support queries current owner workspace IDs for the signed-in subject and
fetches only eligible decisions. Support checks ownership again for every individual workspace
case read, download and action. If the directory is unavailable, workspace decisions stay hidden.
Maintain a monitored contact for missed notices. Test both current and former owners.

```sh
docker compose --profile support up -d --build
curl -f http://127.0.0.1:5291/health/live
curl -f http://127.0.0.1:5291/api/support/config
```

The private console stays on loopback port 5290. For Helm, set `support.enabled` and `support.hostnames`.
Both sites then read one settings file, and the public site drops everything that is the console's: providers,
reviewers, item keys, dispatch and retention. It refuses the console's routes. A database login of its own is
[described with the chart](self-hosting.md#database-and-credentials). Set request limits at the edge per client and protect fallback access
during floods. Test with scripts off and with the identity service unavailable. Avoid caching and
logging URLs, case IDs, bodies, bearer tokens, receipt keys or cookies. Keep analytics off Support.

Guests keep the case ID and a random recovery key. Losing it prevents guest access. The database
stores a digest. Members use their own sign-in. Replies are visible only to the intended party.
Ask for a short description and a reference. Never solicit sensitive files, credentials, illegal
material or intimate media. There is no evidence upload, isolated review environment or automatic
legal filing. Use a separately controlled preservation and specialist response procedure.

## Connect a product

On a private queue, set `ServiceKey` to a unique 32–64 byte Base64-encoded random secret and
`ItemKinds` to exactly the types the adapter enforces. Use the same identifier as the app instance.
Keep profile and agent decisions in a dedicated identity queue, separate from product item types.
Each brand, installation and credential purpose requires a separate key. Never reuse a provider
signing key. Every app has the same settings for its side, under **Reports** in its `docs/shared-settings.md`. Connect one
only after its [earlier decisions](migration.md) are here.
`/internal/support/v1/` is on the private port 8081 alone. Never publish that port. Service requests send `X-Instance-Key`.
Bugs use the same private route with a description, subject, version and request ID. A queue can
take bugs alone with an empty item list. No product submits decisions on public routes.

The client polls `decisions` in order, commits visibility and position, then calls `acknowledge`.
Track both positions per instance. Stop rollout if a page is missing, an epoch changes or enforcement
cannot be proven on every serving path. Freeze writes, reconcile effective restrictions and restore
the matching database before resuming. Never clear a cursor on a serving deployment to skip a gap.
Three distinct ordinary reports request a temporary hide and require human review. Whoever published it
finds the case and notices about requested changes in Support. Profiles and agents are exempt from that threshold.
Independent legal restrictions survive another case's successful appeal. **The item now** on a case tells a custodian
whether the item is hidden or visible after all decisions about it, and says so while the product hasn't taken the last one over.
Refresh the case to ask again. That a product took a decision over isn't proof that nobody can reach the item. For a removal that has
to be proven, check the public page, player, direct files and previews separately.

### What was reported

A product can send a copy with a report: the reported text, its address and up to four pictures, or for a bug the page, the browser,
its log and a screenshot. It does so when `AdministrationSupport:SendCopies` is on in that product, which it isn't at first. Reviewers
open the copy with **Show what
was reported**, which the journal records. It is never part of the conversation that a reporter or an owner reads. Pictures
are PNG, JPEG or WebP, and a copy that breaks the limits is left out while the report still counts. Tell people in your privacy
policy that reports include a copy and how long you keep it.

### Products in the same cluster

Every private address must use HTTPS. `Administration.AllowPrivateHttp` also accepts `http` for providers, products, Accounts and
the dispatch address. Use it only inside a cluster whose network policies admit nobody but these services.

## Response and retention

The private worker checks clocks every 30 seconds. Version 1 internal triage targets are 15 minutes
for threats and child safety, an hour for intimate imagery, 24 hours for privacy or copyright and
48 hours for ordinary requests. An urgent case is due at once. Multiple categories keep separate clocks. These targets do not
determine legal deadlines. Assign an on-call specialist, calculate applicable deadlines separately,
preserve evidence lawfully and document all required escalation and notice decisions. Verify identity
and authority outside the case before recording verification. The 30-day appeal window uses UTC.

Configure private `Support.DispatchUrl` as a fixed HTTPS relay endpoint and `Support.DispatchKey`
as another Base64 secret. The POST sends a durable notice ID, case ID, instance, revision, topic and
creation time. The relay must verify `X-Dispatch-Key`, deduplicate `Idempotency-Key` and return a 2xx
only after durable acceptance. It must page staff for urgent and overdue topics and track acknowledgments
and deputy escalation. This receipt alone cannot prove a person saw a page or a customer received
notice. Without a relay, notices remain pending. Custodians check `GET /api/cases/health` for
pending counts, overdue work and per-instance propagation. Test an offline relay and repeated delivery.

Turn on `Support.DispatchRecipients` for a relay that knows people by their subject, such as
[Accounts](https://github.com/jagveerllc/accounts/blob/main/docs/administration.md), which sends the emails itself. Each notice
then has `recipients`: a list of `{ "subject", "audience" }`, where the audience is `staff`, `applicant` or `owner`. An alert is
for the reviewers who may open the case (only the specialists of its queue when it needs one), and never for someone whose own
case or content it is, unless one person reviews everything. A response is for the members who can read it in Support.
Guests aren't in the list: they have a recovery key and the site's page.

Provide all Base64 keys on one line without whitespace. The worker alternates new urgent,
overdue and deputy alerts with queued notices and retries. It claims each notice for 15 seconds
before sending. A failed request goes to the back of the retry queue. A dispatch pass attempts
at most 100 notices and allows 12 seconds for network calls so a slow relay cannot monopolize the
worker. A crash or a late acknowledgment can still cause duplicate delivery. Always deduplicate
by notice ID and monitor the oldest pending notice even during an apparently successful recovery.

Content redaction is off by default and requires a configured relay to settle outstanding notices.
If approved, `Support.RetentionDays` accepts 90–3650 days after
closure. The worker skips cases with a hold, an open task, an undelivered notice or an active
restriction. Review active restrictions regularly. The complete case remains available to authorized
reviewers while a restriction is in force so that they can evaluate a restoration. Once all blockers
clear, the latest case closure date still applies. A case past the retention period can be redacted on
the next pass. Before upgrading, check for already redacted restrictions and escalate each to the
authorized recovery team. The worker cannot reconstruct earlier evidence. It clears applicant, owner,
contact, guest access, references and message text, and deletes the copies of what was reported. It retains decision identifiers, fingerprints,
timestamps and staff accountability. Inventory exports, backups, relay copies and legal holds separately.
Rehearse deletion and hold restoration before enabling any retention policy.

## Privacy requests

Two optional manual steps have guidance in the operator console. Use `service-records` to record
the outcome for Accounts, the identity issuer and each affected service. Use `external-copies` to
record applicable processor, backup, preservation and retention outcomes. Enter a private receipt
reference or a reason for excluding an inapplicable step. Neither step runs an erasure. Review
already verified open cases manually when adding these steps, as the original checklist stays in effect.

Before verification, the applicant can correct the contact email on a privacy case or withdraw
a standalone request. A parallel safety or legal concern keeps its own clock. Withdrawal cannot
erase a hold. Signed-in Team owners can select **Track a request** to access an eligible decision by its case ID.
**Download my messages** repeats the authorization check and produces the currently visible
thread only. Use the Accounts and product export procedures for the rest of a subject’s data.

Set `Processors` on each private queue to an array of up to 12 stable processor IDs, for example
`["mail", "backups"]`. Verification records that list on the case. Changing configuration later
does not remove existing obligations. Validate the applicant, authority of any agent and scope of
the request outside Support. For each processor, complete the authorized operation in its source
system and record a receipt or reasoned exclusion. A failed check makes the case urgent, alerts the reviewers and leaves
the step open. The case can't be closed while a step remains. Confirmations
are operator attestations. They cannot themselves issue vendor instructions, remove an account,
change a backup or override a hold.

See [offline preservation](evidence.md) and [migration limits](migration.md) before switching
a service or moving case material. Keep custody and approval records separate from public replies.

## Acknowledging urgent work

Whatever a reviewer does about a case after an urgent or overdue alert acknowledges it: an answer, a decision, or a private
note when the rest has to wait. With several reviewers there is also **Assign to me**, and if nobody acts within five minutes the
worker queues a `deputy` notice, even if the first page was accepted by the relay. An appeal starts its own triage clock.
A closed case with a task left still shows its next deadline. With several reviewers, configure the deputy topic to reach a second human. The health endpoint
also reports the oldest pending notice and the number of cases with unacknowledged alerts.
In the console, a custodian reads above the cases when notices weren't sent or a product didn't take over a decision for more than
15 minutes. Monitor those fields independently from the site. If delivery stops, a duty reviewer must
inspect pending work and contact the deputy directly. Exercise the failure path with synthetic
cases and record time to acknowledgment and visibility changes.

Public registration can include a server-only `Support.HistoryOnly` array of otherwise unlisted
instance IDs. This requires member sign-in. The intake directory omits them, and opening a new
case for an unlisted ID is rejected. An authenticated participant can still respond to their existing
case. This setting does not grant access to the operator desk or authorize a Team member by itself.
Where one file describes both sites, as in the chart, name a queue in both `Support.Queues` and `Support.HistoryOnly`: the
console works on its cases, and the public site doesn't list it.

During replay the feed suppresses an obsolete restore when the same item has a later restriction.
The journal retains the original decisions. A final authorized restore still takes effect at its
own position. Isolate all consumers, shared databases and serving paths from public traffic during
a rebuild. Reconcile the entire feed, compare effective decisions to independently observed exposure
and check removals before reopening traffic. Never use an intermediate page as a complete snapshot.

## Repeat reports

**Several people who report the same version of an item are one case for the reviewers.** It says how many they are, holds what each
of them wrote and the copies they sent, and is as urgent as the most urgent of them. An answer goes to all of them, and one
decision closes all of it. Each reporter follows a case of their own in Support and never learns of the others. Only the first
report sends the reviewers a notice, and a later one when it makes the case urgent or hides the item. A notice that was
[linked to an item](#connecting-a-notice-to-an-item) stays a case of its own, and so do legal and safety cases.

An ordinary report counts once per reporter and item version. A new unsafe, illegal or malware
category from the same person on an open ordinary case records the additional details, shortens
the triage target to at most 15 minutes and sends another urgent alert. Repeating that category
does not page staff or add another vote. Send further details through the existing ticket.
Copyright notices remain independent. A new report cannot modify an owner's pending appeal.

## Connecting a notice to an item

By default a public or guest reference is only text. A specialist can link an eligible open report,
copyright, safety or threat case to an item on its own product. Add an exact private HTTPS
`ItemOrigin` (scheme and host, no trailing slash), the allowed `ItemKinds` and a distinct
`ServiceKey` to that entry in the operator's `Support.Queues`. Do not expose this endpoint or key on
the public process. Limit network access to registered services. Use a separate queue for identities.

Select **Verify and link item**, choose a registered kind and enter the canonical UUID from an independently
verified source. The private product route `POST /internal/support/v1/{instance}/verify-item` checks
the reviewer and returns the current author and version. A restriction requires a second lookup.
If ownership or version changed, investigate and obtain a current case. The linked notice contributes
no automatic reporter vote. The owner can see the item identifier and messages intended for them.
Use a staff note for confidential details. Never paste reporter contact information into an owner reply.

## Tracking separate obligations

**Cases** in the console has two tabs. **To do** (`GET /api/cases?status=attention`) lists every open case and the closed ones
with a task left, what is due first on top. **History** (`status=closed`) lists what is done, the last closed first. A case is
open, appealed or closed, and never in both.

An answer and the end of a case are one step: **Send and close**. For a reported item, choose **Leave it visible**, which has a
message to the reporters ready, or **Hide the item** with the reason for its owner. What is seldom needed, such as a hold, is under **More**.
Only a case about privacy, safety or the law can get deadlines of its own.

Set `Support.IntimateImageFollowUpHours` on both surfaces to schedule removal, identical-copy search
and notice checks at intake for any request including intimate imagery. This is off by default.
Choose an internal interval in hours, for example 48. Triage remains urgent. Review promptly, even
for incomplete requests. Record earlier email receipt if applicable. This can only shorten deadlines,
using the original interval even after a settings change. Review earlier cases manually.
Record the serving checks or explain why removal does not apply. The API requires
`removalOutcome` of `serving-checked` or `not-applicable` and a private explanation to complete an
automatically scheduled removal. Contact guests manually when required. Do not assume a public reply
sent them an email.

Specialists can enter an absolute due time and the reason for a notice, removal, copies search,
filing, preservation, rights request or proposed restoration. Use the approved legal calendar and
record the evidence reference. The UI converts the reviewer's local time to UTC. The earliest open
task drives the queue, including after a content decision. A completed task records staff
attestation. It does not send a statutory filing, establish a preservation hold, or change visibility.
Track the actual work separately, including the custody action, affected copies, required external
delivery, exceptions and confirmation. Follow [response procedures](response.md) and the
[relay guide](relay.md) for escalation and missed deliveries.

For a closed restriction the proposal date is the earliest permitted restoration. No timer publishes
content. A different specialist who did not make the restriction must check the evidence and choose
the lift action after that date. The proposer cannot approve their own proposal. A hold or intervening
appeal invalidates the proposal. Where [one person reviews everything](#when-one-person-runs-the-installation), **Show it again**
works without a proposal, unless a date was recorded that has to pass first. Close the stale task with an explanation, release any hold under
the applicable authority and reassess before proposing again. Other independent grounds continue
to apply. Verify both feed acknowledgment and actual access before telling the owner it is visible.

### Checking processor receipts

The default manual checks remain available for processors without a receipt source. To require
source confirmation, put a `Receipts` array alongside `Processors` in a **private** queue entry.
Use independent strong keys from the secret store and configure only verified HTTPS origins.
Keep every route off public ingress. The following fragment illustrates connections for a
queue with ID `accounts`. The operator must still check backups manually.

```json
{
  "Processors": ["archive", "backups"],
  "Receipts": [
    {"Processor":"archive","Origin":"https://receipts.internal.example.org","Key":"<gateway-key>"},
    {"Processor":"account-deletion","Origin":"https://accounts.internal.example.org","Key":"<deletion-receipt-key>"}
  ],
  "PollReceipts": false
}
```

1. Verify the request and the authority to act. The signed-in account holder can request their own
   account deletion. In that case select **Verify account deletion request**. This adds an Accounts
   evidence requirement. It never deletes an account. Other requests use **Record verification**.
   Keep guest and representative requests under manual review. Do not add `account-deletion` to
   `Processors` when using its special endpoint.
2. Use the [private processor gateway](privacy-bridge.md) to register the external reference with
   the original verification revision, which the conversation of a privacy case shows. Third-party queries contain only the case
   ID and that revision. Only the dedicated Accounts endpoint receives the authenticated applicant
   subject and original receipt time. Its queue ID matches `ProfileSupport:InstanceId` and its key
   matches `ProfileSupport:DeletionReceiptKey`. The queue ID and origin must also match the private
   `Support.Review` identity registration. Accounts must confirm both the local deletion and
   issuer cleanup after intake. Other copies still have their own obligations.
3. Use **Check … receipt** to read the status. `PollReceipts: true` allows the private worker to
   repeat these read-only checks every five minutes. A pending result keeps the step open. A
   failed or unavailable poll alerts staff. A fulfilled result records an opaque reference in
   private history. Changes to the processor or origin cannot silently replace a source pinned
   at verification. Restore the registered route to finish any pending cases. Key rotation can
   keep the same route.
4. A hold pauses receipt checks. Coordinate preservation separately with each system immediately.
   A hold in Support cannot stop another service or recall a request already in flight. Inspect
   receipts and manual steps before closing. A completed preparation does not prove delivery to
   the requester. Record final delivery, legal exceptions and remaining retention separately.
