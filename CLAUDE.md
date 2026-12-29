# CLAUDE.md

Guidance for coding agents working in this repository.

Administration is where the people who run an installation of the Jagveer apps review reports and make editorial and
administrative changes. The **console** (operators only) shows what each connected service offers and has the reviewers' cases.
**Support** (public, optional) is where people report a problem, follow their case and appeal. The apps and Accounts work
without it. AGPL-3.0-only.

| Before changing | Read |
|---|---|
| what a service must implement, manifests, signing | [docs/providers.md](docs/providers.md) |
| cases, queues, deadlines, appeals, retention, what products call | [docs/support.md](docs/support.md) |
| settings, Compose, the chart, database logins | [docs/self-hosting.md](docs/self-hosting.md) |
| operators' sign-in | [identity/README.md](identity/README.md) |
| what a product gives up when it connects | [docs/product-cutover.md](docs/product-cutover.md) |

## Layout

```text
backend/                  .NET 10 (Administration.slnx)
  Administration.Api/            Program.cs (one image, two surfaces), routes, authentication, workers
  Administration.Application/    Registration (Administration section), SupportSettings (Support section), contracts
  Administration.Domain/         Cases, clocks, decisions, copies and their rules
  Administration.Infrastructure/ OperationsDb and migrations, CaseDesk, CaseMaintenance, clients of providers and products
  Administration.Tests/          xUnit; ADMINISTRATION_TEST_POSTGRES adds the PostgreSQL tests
spa/administration/       Angular 22: src/ is the console, support/ the public site, shared/ what both have. Both are in the shared
                          packages' frame (`AppShell`), with their controls, dialogs and colours
charts/administration/    Helm chart; ci/ has value sets and template-assertions.sh
identity/                 The operators' and members' Keycloak clients, with their checks
examples/                 A small provider (bulletin.mjs), settings and the test of a whole installation
tools/                    Operators' own tools, without dependencies: relay, evidence, inspection, privacy, legacy-items, recovery
cloudbuild/               ci.yaml and images.txt; the rest are copies
```

## Commands

```bash
docker run -d --name administration-test -p 127.0.0.1:5432:5432 -e POSTGRES_PASSWORD=postgres postgres:17-alpine
ADMINISTRATION_TEST_POSTGRES='Host=127.0.0.1;Port=5432;Database=administration_test;Username=postgres;Password=postgres' \
  dotnet test backend/Administration.slnx -c Release
(cd spa/administration && npm ci && npm run lint && npm run format:check && npm run typecheck && npm test -- --watch=false && npm run build)
backend/scripts/add-migration.sh <Name>            # check-migrations.sh fails on a model change without one
charts/administration/ci/template-assertions.sh    # after a chart change, with helm lint of each ci/*-values.yaml
docker compose --profile support up -d && scripts/compose-smoke.sh
```

[CONTRIBUTING.md](CONTRIBUTING.md) has the other checks. `cloudbuild/ci.yaml` runs all of them on every push to `main`.

## Rules

**Two surfaces, one image.** `ADMINISTRATION_SURFACE` is `operator` or `support`. Support never maps a console or `/internal` route,
and drops every key, reviewer and provider from its settings (`ForMembers`). A new setting that Support doesn't need is dropped
there too, with a case in `SurfaceTests`. `/internal/*` and `/health/ready` answer only on the internal port (8081), which is
never published.

**Who may do what.** Grants and reviewers are in the settings, by the issuer's subject, never in the database. Every read and change
by an operator is journaled. A provider checks the signed operation again: the console's word alone is never enough. What a
caller may not know about answers 404.

**The web apps** look like the other apps: use what the shared packages have before making a piece of your own. In the console,
what decides, what changes and what takes away stay in different places. A provider says which is which (`kind`), never the web app.

**Independent review.** Nobody decides an appeal of their own decision or a case about their own content, unless
`Support.SoleReviewer` is on, which needs exactly one reviewer. Don't add another way around it.

**People's text and pictures** are untrusted and private. They are never HTML, never in a log, a notice or a journal entry, and what was
reported (`Copies`) goes to reviewers only. Retention removes them.

**Decisions** reach a product as an ordered feed. Never renumber, rewrite or skip an entry.

**Changes are safe to repeat.** A request ID identifies one change, and every worker may run twice at once.

**Migrations** only add. A new table or column also changes `Administration.Infrastructure/DatabaseAccess.sql` (what each server's
login may do), the target in `tools/legacy-items/schemas.json` with its line in docs/migration.md, and the digest and tables in
`tools/recovery/verify.mjs`.

**No hosted values**: company names, domains, project IDs or secrets, except in TRADEMARKS.md, NOTICE and the source link of the image.

**Shared code** is in the shared packages' repository: design, Angular and .NET packages, and the originals of the build scripts, lint
rules, chart templates and image digests that are copied here (a copy says so: never edit it). Its `CLAUDE.md` and
`docs/standards.md` say what belongs there and how to upgrade.

**Docs** change with the behaviour. A change people notice gets a line in CHANGELOG.md. Releases are tags `vX.Y.Z` on `main` with a
section there.
