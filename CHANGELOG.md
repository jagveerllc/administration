# Changelog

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
