# Changelog

## 0.5.2 (2027-01-02)

- Text fields and lists have an edge that is easy to see on both themes, with at least 3:1 against what is around them (WCAG 1.4.11).
- The console and Support serve the licenses of their npm dependencies at `/3rdpartylicenses.txt`, and of their fonts at `/fonts/licenses/<family>/LICENSE`, which answered 404 before.
  Whoever passes on the image passes them on too.
- The shared packages are 0.1.11.

## 0.5.1 (2026-12-30)

- A later reporter's follow-up reaches the reviewers as a message of its own on the item's case, and each reporter still sees only their own words.
- An answer or a decision that was prepared before another person reported the same item has to be looked at again before it is sent.
- An item that several reports have hidden for now is due within 15 minutes, like every other urgent case.
- The shared packages are 0.1.10.

## 0.5.0 (2026-12-30)

Working on cases is simpler, and one event leaves one record.

- **Several people who report the same item are one case for the reviewers**, with what each of them wrote. One answer reaches all of them and one decision closes
  all of it. Each reporter still follows a case of their own in Support. Only the first report sends the reviewers a notice, or a later one that makes it urgent.
- **Cases has two tabs, To do and History**, in place of a list of statuses. A case is open, appealed or closed. New, in review and escalated are gone: whether it
  is urgent is said beside it.
- **Send and close** answers a person and ends the case in one step. For a reported item there are two decisions, **Leave it visible**, with the words for the
  reporters ready, and **Hide the item**. A hold and what else is seldom needed are under **More**. Escalate and Dismiss are gone, except for a privacy request
  whose sender can't show who they are.
- **The overview has one list of what is to do**: the cases first, then what waits in each service.
- The queue health page is gone. The console says above the cases when notices weren't sent or a service didn't take over a decision for 15 minutes.
- **Reading is recorded once an hour** for each person and page, not at every click.
- Whatever a reviewer does about a case acknowledges its alert. **Assign to me** is offered only with several reviewers.
- Only cases about privacy, safety or the law get tasks and deadlines. Where one person reviews everything, **Show it again** needs no proposal first.
- A decision about an item no longer queues a notice with the topic `visibility`, and the relay in `tools/relay` refuses that topic.
- The migration `OneOpenStatus` changes the statuses. `GET /api/cases/health` says in `waitingSince` how long a service hasn't taken over a decision.

## 0.4.1 (2026-12-30)

- **Reloading a page no longer signs out**, in the console and in Support. The browser keeps the session, as in the other apps: another tab, the back
  button and a computer that slept find it too. Signing out does it in every tab, and the identity provider's limits still end it. Each sign-in to the
  console asks for the password and the code, as before.
- A connection that fails for a moment no longer ends the session.
- `Administration.RecentSignInMinutes` says how long after signing in an operator can change something before the console asks for the password and the
  code again. It was always 15 minutes, which is still the default.
- **The numbers in the menus go when the work is done**: after a change every number of the service is counted again, and once more a few seconds later. Opening
  a list also corrects its number.

## 0.4.0 (2026-12-30)

- **The console starts with what needs attention**: every open case, and closed cases that still have tasks. The overview shows the same list
  (`GET /api/cases?status=attention`). **Open** and the API without a filter work as before.
- **A case shows whether the app has the decision.** A reviewer who may see private details finds the latest decision about the item across all cases, and
  whether the app has acknowledged it.
- **Requests about intimate images can get their deadlines by themselves**: `Support.IntimateImageFollowUpHours`, off by default, schedules the removal, the search
  for copies and the notices when the request arrives. An earlier email brings them forward, and a task ends with its outcome or the reason why it doesn't apply.
- Support says what such a request needs, also when somebody adds the topic to another one.
- Two optional steps for privacy requests, `service-records` and `external-copies`, have guidance in the console.
- The guides say what one operator alone can and can't show with a restore drill ([recovery](docs/recovery.md)).
- Upgraded: the shared packages 0.1.9.

## 0.3.0 (2026-12-30)

- **What waits for an operator is counted**: the overview lists it for every service, with the names of the first records, and the menus and
  tabs show the numbers. A click opens the right tab.
- **An approval takes one click** when the service asks for nothing else. The record says everything that the decision is about, with links to the
  pages that it concerns. After every change the window closes, a message says what happened, and the list is up to date.
- **A service that was just updated says so** instead of asking for a review: nothing is wrong with it, and the console opens it again by itself
  once the installation has registered its new version.
- **Manifests can say more** ([guide](docs/providers.md#arrange-what-the-console-shows)): `queue` of a view and `type: "link"` of a column. An
  older Administration refuses such a manifest, so update it before the services.

## 0.2.0 (2026-12-29)

- **The console and Support look and work like the other apps**: the shared frame, controls, dialogs, colours, and the light and the dark
  theme.
- **The console has a new order.** The menu has the overview, the cases and each connected service. A service has its own menu, a
  resource can have tabs, and a record opens in a window that keeps decisions, other changes and removals apart.
- **A case has its conversation on one side and its actions on the other**, grouped into the decision, the reported item, who handles it,
  and tasks with deadlines. The list starts with what is open and can show one queue.
- Support has a page and an address for each topic, for tracking a request and for the person's own requests.
- **Manifests can say how the console arranges a resource** ([guide](docs/providers.md#arrange-what-the-console-shows)): `group` and
  `views` of a resource and `kind` of an action. An older Administration refuses such a manifest, so update it before the services.
- The console links the Terms and the Privacy Policy too (`Support.TermsUrl` and `Support.PrivacyUrl`).
- `GET /api/config` and `GET /api/support/config` have the shape that they have in every app, with the version. The image takes the version as
  the build argument `VERSION`.

## 0.1.1 (2026-12-29)

- **The console and Support can each have a database login of their own** ([guide](docs/self-hosting.md#database-and-credentials)):
  `externalDatabase.console` and `externalDatabase.support` in the chart. The migration gives them their rights after every release, so the
  script `deploy/postgresql/access.sql` is gone.

## 0.1.0 (2026-12-29)

The first release.

- The operators' console: one place for the editorial and administrative actions that each connected service describes, with
  permissions per operator, a reason for every change and a PostgreSQL journal.
- Support, an optional public site: guests and members report problems, follow their cases, answer and appeal.
- The reviewers' desk: queues per product, deadlines, holds, appeals, linked items, and a copy of what was reported. Decisions reach the
  products over private routes.
- Notices to staff and to the people concerned, through Accounts or the standalone relay.
- An installation that one person runs can let that person review everything (`Support.SoleReviewer`).
- One image, a Compose file and a Helm chart for both sites.
- Tools to move earlier decisions from Accounts, preserve evidence, inspect files in isolation and verify a restored database.
