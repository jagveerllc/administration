# Self-host Administration

Use a private HTTPS origin dedicated to operators. The Angular console and ASP.NET API share
one container listening on port 8080. PostgreSQL 17 holds the operations journal. The
installer needs access to your identity provider and the private backends of the services you manage.

## Configure access

1. Follow the [Keycloak instructions](../identity/README.md). Use the same subject identity that
   your services use for admission and deletion. Use the exact issuer from the realm discovery document.
   Keep a verified administrator recovery path outside the console.
2. Build or obtain each provider's exact manifest for the instance ID. Review the fields, actions,
   the service implementing them and its private TLS origin. Follow [provider registration](providers.md).
3. Prepare a private copy of [registration.json](../examples/registration.json). Replace the sample
   source URL, authority, instance ID, origin, digest, credentials and grants. The example deliberately
   fails registration with the placeholder key. Use the operator's exact, case-sensitive subject ID.
   A read-only operator needs just the resource's `.read` grant. A write grant also needs `.read`.
   A registration with `"Providers": []` starts with all operator access denied.
4. Configure the provider with its own subject allowlist and the same unique signing key.
   Generate a fresh key for each instance using `openssl rand -base64 32` in your secret provisioning
   process. Store these credentials only in the two backends that use them.

Supply a JSON file at the absolute path in `ADMINISTRATION_CONFIG`. Normal ASP.NET environment
variables override individual values. Keep arrays in one place to avoid merged configuration entries.
Use `ConnectionStrings:Administration` for a dedicated PostgreSQL database and
`Administration:SupportUrl` only for an existing, separate support site. Provider origins must use
HTTPS and contain no path, trailing slash, query or credentials. Only Development permits loopback HTTP.

## Docker Compose

Run from a clean checkout with Docker Compose v2. For a fresh installation, create the following
files once. Keep the same database password when restarting the stack.

```sh
umask 077
mkdir -m 700 secrets
cp examples/registration.json secrets/registration.json
printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 32)" > .env
```

Edit the registration as described above. Compose supplies the database connection string and
keeps the database port private. Compose file mounts preserve host permissions. In a directory
accessible only to the installer, make the file readable to the non-root container user.

```sh
chmod 0444 secrets/registration.json
docker compose build console
docker compose up -d --no-build
docker compose ps -a
curl -f http://127.0.0.1:5290/health/ready
```

A successful migration exits with code 0. The console starts after it and listens on host loopback.
Terminate TLS at a private reverse proxy. Route the operator origin root and `/api/` on that same host.
Do not expose health probes, provider endpoints or the database to the public internet. Disable access
logging of query strings, authorization headers and bodies at the edge, including OIDC callbacks.
Use a trusted CA for the issuer and every provider. Configure the provider endpoints and discovery
document under their respective approved origins.

## Kubernetes

Build the [image](../Dockerfile), push it to your own registry and record its immutable digest.
Use an existing database with a protected connection and backups. This time include
`ConnectionStrings.Administration` in the JSON file. Mount a pre-existing Secret named
`administration-registration` with exactly one `registration.json` key. Protect access through
cluster RBAC and secret encryption. A separate `migrationSecret` can carry the same settings
with a database role allowed to apply schema changes.

```sh
helm upgrade --install ops charts/administration \
  --namespace operators \
  --set-string image="$IMAGE_WITH_DIGEST" \
  --set-string registrationSecret=administration-registration \
  --wait
```

Create the namespace, Secrets, network policy and private TLS route before routing staff traffic.
The chart creates a pre-install and pre-upgrade migration Job, a Deployment and a ClusterIP Service.
Permit egress only to DNS, the issuer, database and reviewed provider origins. Restrict ingress
to the private proxy and probes. Check the migration job before rolling back application binaries.

## Operate and revoke

- Keep credentials, signing keys and database backups out of the image and Git. Restrict access to
  the journal. Read entries record the subject, time, instance and resource. Operation entries include
  the target, reason and revision. Train operators to omit personal details from reasons.
- Back up and restore the journal and provider receipts together. Set retention and protect audit
  copies before production use. This release has no automated retention or external audit export.
- Resolve an uncertain change by preserving its original request ID, target, revision and reason.
  Check provider receipts against incomplete journal rows before making a fresh decision.
- Revoke urgent access in the provider first. Remove the affected grant and restart every console
  replica. Configuration is loaded at process startup. Use `docker compose up -d --force-recreate console`
  or `kubectl rollout restart deployment/ops -n operators` after changes, including key rotations.
  Never reuse an instance ID for another service. Removing a registration leaves its audit history intact.
- Verify a read-only account, a denied account and a permitted change on a test instance before enabling
  staff access. The [security policy](../SECURITY.md) describes remaining deployment responsibilities.

## Separate Support site

See [Support deployment and verification](support.md) for the opt-in second service, required
queue permissions, public fallback, service keys, current owner checks and delivery monitoring.
