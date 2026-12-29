# Administration

[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue.svg)](LICENSE)

Administration is for the people who run an installation of [Accounts and its apps](https://github.com/jagveerllc/accounts): one place
to answer what people report, and to make the changes that only operators make. An installation works without it. Then reports go to
Accounts, and each service keeps its own controls.

## What it does

- **The console**, for operators only. Each connected service describes what it offers, such as featuring a title or approving a price,
  and the console shows an operator what they were granted. Every change has a reason and goes into a journal.
- **The reviewers' desk**, in the console: a queue for each app with deadlines, holds, messages, decisions and appeals
  ([Support](docs/support.md)). The apps hide or show what is decided there.
- **Support**, an optional public site. People report a problem, with or without an account, follow their case, answer and appeal.
- **Run by one person or by many.** With several reviewers nobody decides an appeal of their own decision. One person alone can
  [decide everything](docs/support.md#when-one-person-runs-the-installation), with each step in the journal.

## How it fits together

One image runs as two services, so that the public site has none of the console's routes, keys or lists.

```mermaid
flowchart LR
  operators([Operators]) --> console[Console and desk<br>private]
  people([People]) --> support[Support<br>public]
  apps[The apps] -- reports --> console
  console -- decisions --> apps
  console -- signed changes --> services[Accounts, Ayrport, Biostox]
  console & support --> db[(PostgreSQL)]
  console & support -- sign-in --> identity[Accounts' Keycloak]
```

1. An operator signs in with a password and an authenticator app. The server checks the issuer, the client, how they signed in and
   whether their subject has a grant.
2. The console asks each service for its manifest, whose digest an operator approved before, and shows the resources and actions that
   this person was granted. A manifest is plain text and data: it brings no script and no address.
3. For a change the server asks for a recent sign-in, writes the intent to its journal and sends the service one signed operation.
4. The service checks the operator and its own rules again, makes the change in its own database and answers with a receipt. When the
   answer was lost, the same request can be sent again and changes nothing twice.

## Run it

You need Docker with Compose v2, an identity provider and at least one service to connect.
[Self-hosting](docs/self-hosting.md) has the steps for Compose and for Helm. An installation that is described in Accounts' installation
file gets [the configuration of both sites](https://github.com/jagveerllc/accounts/blob/main/docs/administration-installation.md) from it.
To see the console with two small made-up services on your computer, follow the [bulletin example](examples/README.md).

## Read on

| To do this | Read |
|---|---|
| Install, upgrade, revoke access | [Self-hosting](docs/self-hosting.md), [operators' sign-in](identity/README.md), [restoring the database](docs/recovery.md) |
| Answer reports: queues, reviewers, notices, privacy requests, retention | [Support](docs/support.md), [the mail relay](docs/relay.md), [receipts of processors](docs/privacy-bridge.md) |
| Prepare for serious cases | [Rehearsal and response](docs/response.md), [preserving evidence](docs/evidence.md), [inspecting a file in isolation](docs/inspection.md) |
| Connect an app, or move its earlier decisions here | [What each product hands over](docs/product-cutover.md), [moving decisions from Accounts](docs/migration.md) |
| Let a service of your own be administered here | [Providers](docs/providers.md) |
| Change the code | [Contributing](CONTRIBUTING.md), [changelog](CHANGELOG.md) |
| Report a vulnerability | [Security](SECURITY.md) |

## License

Administration is free software under the [GNU Affero General Public License, version 3 only](LICENSE) ([NOTICE](NOTICE)). You may run
it, change it and charge for it. If people use your changed version over a network, offer them its source code: the link in the footer of
both sites is there for that, and `Administration:SourceUrl` is its address. The parts it shares with the apps are in
[packages](https://github.com/jagveerllc/packages), under the same license.

The name and the logo aren't covered by the license. [TRADEMARKS.md](TRADEMARKS.md) says how you may use them.
