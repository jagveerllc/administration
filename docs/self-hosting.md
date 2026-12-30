# Self-host Administration

Use a private HTTPS origin dedicated to operators. The Angular console and ASP.NET API share
one container. It listens on port 8080 for browsers and on port 8081 for the products' servers and the readiness
probe. PostgreSQL 17 holds the operations journal. The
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
   `RecentSignInMinutes` (15, up to 1440) says how long after signing in an operator can change something. After that a change
   asks for the password and the code once more.
4. Configure the provider with its own subject allowlist and the same unique signing key.
   Generate a fresh key for each instance using `openssl rand -base64 32` in your secret provisioning
   process. Store these credentials only in the two backends that use them.

Supply a JSON file at the absolute path in `ADMINISTRATION_CONFIG`. Normal ASP.NET environment
variables override individual values. Keep arrays in one place to avoid merged configuration entries.
Use `ConnectionStrings:Database` for a dedicated PostgreSQL database and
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
curl -f http://127.0.0.1:5292/health/ready
```

A successful migration exits with code 0. The console starts after it on `127.0.0.1:5290`. Port 5292 is the private port:
only products' servers may reach it.
Use this local example only for rehearsal. It shares a single database owner credential but places
the console, optional public service and migration job on separate database networks. Only the two
serving processes have outbound networks. Terminate TLS at a private reverse proxy. Follow the
route allowlists below, including a separate private route for product callbacks when configured.
Do not expose health probes, provider endpoints or the database to the public internet. Disable access
logging of query strings, authorization headers and bodies at the edge, including OIDC callbacks.
Use a trusted CA for the issuer and every provider. Configure the provider endpoints and discovery
document under their respective approved origins.

## Kubernetes

The chart in [charts/administration](../charts/administration) runs both sites from one image, with one settings file and
one Secret. Its [values](../charts/administration/values.yaml) explain every setting.

| Component | What it serves | Service |
| --- | --- | --- |
| `backend` | The operators' console and API on container port 8080. The private API for products and the readiness probe on 8081. It also runs the workers. | `<release>-administration-backend`, port 8080, for people. `<release>-administration-api`, port 8080, for products' servers (container port 8081). |
| `support` | The public Support site on 8080. It has none of the console's routes, keys or reviewer lists. | `<release>-administration-support`, port 8080 |

### Database and credentials

Use a dedicated PostgreSQL 17 database that is backed up, with an encrypted connection, and rehearse the
[recovery procedure](recovery.md) before changing schema. The chart brings no database.

`secrets.existingSecret` names a Secret in the release's namespace. It has `database-password` and one key for each credential
that the settings call for:

| Key | Needed for |
| --- | --- |
| `console-database-password`, `support-database-password` | A database login of its own for each site ([below](#database-and-credentials)) |
| `<provider id>-signing-key` | Each entry of `config.administration.providers` |
| `<queue id>-support-key` | Each queue that a product sends to |
| `<queue id>-<processor>-receipt-key` | Each entry of a queue's `receipts` |
| `support-reviewer-key` | `config.support.review` |
| `support-dispatch-key` | `config.support.dispatchUrl` |
| `support-ownership-key` | `config.support.ownership`. Only the Support pods get it. |

Leave these keys out of the values: the server reads them from the environment. A pod that starts without a key it needs
stops with a message that names it. Restart both deployments after changing the Secret.

A migration Job runs before each install and upgrade. Set `database.migrate` to `skip` to run
`dotnet Administration.Api.dll migrate` yourself.

To keep the public site away from the operators' journal and from what was reported, give each site a database login of its own. As the
database's administrator, create the two logins without any other right:

```sql
CREATE ROLE ops_console LOGIN PASSWORD '...';
CREATE ROLE ops_support LOGIN PASSWORD '...';
```

Then name them in `externalDatabase.console.username` and `externalDatabase.support.username`, and add their passwords to the Secret as
`console-database-password` and `support-database-password`. `externalDatabase.username` owns the tables and is then only the migration
Job's. After each migration the Job gives both logins the
[rights that their site needs](../backend/Administration.Infrastructure/DatabaseAccess.sql) and takes back any other right on the
tables. It refuses a login with elevated rights, memberships, tables of its own or CREATE. The public site necessarily reads shared case
records. The API decides what an applicant sees.

Without the chart, set `DatabaseAccess__Console` and `DatabaseAccess__Support` to the two names for the `migrate` command, and each
server's `Database__Username` and `Database__Password` to its own.

### Network boundary

- Serve the console on a host of its own, `httpRoute.hostnames` or `ingress.hosts`, behind your private entrance if you have one.
  Support's hosts are in `support.hostnames`. Never give both sites the same host.
- Never publish the `-api` service or port 8081. Products' servers in the same cluster call it, and `networkPolicy.apiIngressFrom`
  names the ones that may. Without entries nobody may.
- `networkPolicy.ingressFrom` names the gateway. `backendEgress` lists what only the console may reach, such as providers in the
  cluster. `extraEgress` is for both sites and the migration Job, such as the database. NetworkPolicy needs a CNI that enforces it,
  and it cannot filter DNS names or paths.
- Set `config.forwardedHeaders` to your load balancer's addresses. Without them the per-visitor limits of Support count every
  visitor as one.
- Use HTTPS only. Turn off edge caching and the logging of URLs, bodies, authorization headers and case keys.

### Install and upgrade

```sh
helm lint --strict charts/administration -f "$VALUES"
helm upgrade --install ops charts/administration -n operators -f "$VALUES" --wait --timeout 6m
```

Test readiness, a denied and a read-only sign-in, a synthetic case and a product's callback before publishing DNS. The migration
Job runs while older replicas still serve, so stop them first for an incompatible change. A Helm rollback does not undo a
migration. On failure keep traffic closed and restore the database and the serving version together.
`charts/administration/ci/template-assertions.sh` checks what the chart renders.

## Operate and revoke

- Keep credentials, signing keys and database backups out of the image and Git. Restrict access to
  the journal. Read entries record the subject, time, instance and resource. Operation entries include
  the target, reason and revision. Train operators to omit personal details from reasons.
- Back up and restore the journal and provider receipts together. Set retention and protect audit
  copies before production use. Check the case retention settings separately from journal retention.
- Resolve an uncertain change by preserving its original request ID, target, revision and reason.
  Check provider receipts against incomplete journal rows before making a fresh decision.
- Revoke urgent access in the provider first. Remove the affected grant and restart every console
  replica. Configuration is loaded at process startup. Use `docker compose up -d --force-recreate console`
  or `kubectl rollout restart deployment/ops-administration-backend -n operators` after changes, including key rotations.
  Never reuse an instance ID for another service. Removing a registration leaves its audit history intact.
- Browsers keep an operator's session in local storage: a reload or another tab doesn't sign out, but **Sign out** does in every tab.
  It ends by itself with the session at your identity provider, whose idle and maximum times apply. Reading needs nothing else, so
  choose those times, and `RecentSignInMinutes`, for the computers that your operators use.
- Verify a read-only account, a denied account and a permitted change on a test instance before enabling
  staff access. The [security policy](../SECURITY.md) describes remaining deployment responsibilities.

## Separate Support site

See [Support deployment and verification](support.md) for the opt-in second service, required
queue permissions, public fallback, service keys, current owner checks and delivery monitoring.

## Pause both surfaces before activation

Keep external routes closed throughout staging. Set the process environment variable
`ADMINISTRATION_STAGED=true` on **every** operator and public pod before starting either API
against the restored database. For Helm use `config.staged: true` with `ingress` and `httpRoute`
off. For local Compose, export the variable before starting the services. Both methods
keep the migration Job separate from the paused runtime setting. Verify that the **exact**
image honors this switch on an isolated database before using it with any real records.
Older images may ignore the variable. The
staged host serves static assets, GET requests for its browser configuration and the two
health probes. Check `X-Administration-Staged: true` on readiness for each replica. Other API
requests return 503, including reads that would record access or create feed cursors. Both
maintenance and processor polling are stopped. This cannot pause outside services, older
replicas, migration commands run separately or notification relays.

Use an isolated rehearsal installation for tests requiring writes. Confirm deadlines and
contact routes are covered during the freeze. After the owner authorizes writes, replace
both sets of pods with `ADMINISTRATION_STAGED=false` and verify their readiness and revision
before reopening traffic. Activation starts background work even while routes are closed.
After any partial activation reconcile worker effects before reverting. Omitting the setting
preserves normal startup. Any value except the lower-case strings `true` and `false` fails startup.
