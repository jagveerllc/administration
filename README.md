# Administration

Administration is a private operator console for self-hosted installations. One console can manage
several services, including two installations of the same product. Each service describes the
resources it exposes, checks its own access rules and executes changes against its own database.

This development release includes the private console and an optional public Support site.
Operators can review a change, complete a provider form, record a reason and retry an uncertain result.
Support handles guest receipts, member history, private replies, case review and appeals. Each deployment
chooses which queues and services to connect. Existing services continue to work before cutover.

- [Configure Support, urgent notices, case access and decisions](docs/support.md)
- [Deliver case notifications through a private relay](docs/relay.md)
- [Inspect approved material in isolation](docs/inspection.md)
- [Rehearse incident response and measure moderation quality](docs/response.md)
- [Check delegated operator permissions in each product](docs/product-cutover.md)
- [Migrate legacy item decisions](docs/migration.md) · [Preserve evidence offline](docs/evidence.md)
- [Verify a database restore](docs/recovery.md)
- [Run the console with Compose or Helm](docs/self-hosting.md)
- [Configure Keycloak and verify operator MFA](identity/README.md)
- [Implement a private provider](docs/providers.md)
- [Run the bulletin example](examples/README.md)
- [Build and test](CONTRIBUTING.md) · [Report a vulnerability](SECURITY.md)

## How it works

1. The operator signs in using a dedicated OpenID Connect client with authorization code and PKCE.
   The API checks the issuer, audience, client, authentication level and the operator’s subject ID.
2. The API requests a pinned manifest at a fixed path on each approved service. The console renders
   plain-text labels and only the resources and actions explicitly granted to this operator.
3. The operator reviews the target, revision and reason. The server checks the reviewed manifest,
   requires a recent sign-in, journals the intent in PostgreSQL and delegates one signed operation.
4. The provider verifies the operator and action, then applies its current rules and records the result.
   The console records a receipt. A lost response can be retried with the original request ID.

The operator origin has no analytics, product scripts or provider credentials in the browser.
Keep the entire origin behind your network access controls. The console does not accept public reports.

## Source and license

[AGPL-3.0-only](LICENSE). Keep the [notice](NOTICE) and respect the [trademark guidelines](TRADEMARKS.md).
Set `Administration:SourceUrl` to the complete corresponding source for the revision you deploy,
including changes and build scripts. The console displays that link.
