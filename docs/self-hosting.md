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
Use this local example only for rehearsal. It shares a single database owner credential but places
the console, optional public service and migration job on separate database networks. Only the two
serving processes have outbound networks. Terminate TLS at a private reverse proxy. Follow the
route allowlists below, including a separate private route for product callbacks when configured.
Do not expose health probes, provider endpoints or the database to the public internet. Disable access
logging of query strings, authorization headers and bodies at the edge, including OIDC callbacks.
Use a trusted CA for the issuer and every provider. Configure the provider endpoints and discovery
document under their respective approved origins.

## Kubernetes

Build the [image](../Dockerfile) for your deployment and record its immutable digest.
The chart creates ClusterIP services on port 8080. Routing and network policies are off by
default for compatibility with installations that supply them externally. For a new deployment
start with the [hardened example](../charts/tests/hardened.yaml). Replace every example value.
Keep the installation's values file outside Git. It names Secrets and contains no credentials.

### Database and credentials

Use a dedicated PostgreSQL 17 database and a verified, encrypted connection. Back it up and
rehearse the [recovery procedure](recovery.md) before changing schema. Use a schema owner
and fresh unrelated runtime logins. The logins need CONNECT on this database but no elevated
rights, group memberships, object ownership or CREATE privilege. Restrict other databases and
remove default PUBLIC grants for this installation. Provision credentials through your secret
manager. Never pass passwords to Helm or put credentials in an image.

Create a dedicated namespace with restricted Pod Security, default-deny ingress and egress,
encrypted Secrets and narrowly scoped RBAC. A user able to launch Pods in this namespace
can effectively access its Secrets. Supply separate, versioned Secrets in this namespace, each
with a single `registration.json` key containing its own `ConnectionStrings.Administration`.
Use the same database for all three.

| Helm value | Server or job | Contents |
| --- | --- | --- |
| `registrationSecret` | Operator | Private provider registration, operator grants, optional private Support queues and service credentials, runtime login |
| `migrationSecret` | Schema migration | Schema owner connection, `Administration.Authority`, `Administration.SourceUrl`, `Administration.Providers: []` and no Support section |
| `supportSecret` | Optional public Support | Separate [public registration](../examples/support.json), public runtime login and any approved ownership credential |

An empty `supportSecret` omits the public workload. Also disable `ingress.support` in that case.
A legacy unhardened release without `migrationSecret` reuses its operator registration for DDL.
Use `hardened: true` for an immutable digest, mandatory separate migration credential, and
required explicit network policies. Distinct names do not establish database privileges. Verify
the contents separately. The chart mounts only the selected file in each process. Use a new Secret
name for every change so the deployment restarts with exactly the reviewed configuration.

### Network boundary

Use a CNI that enforces both ingress and egress policies. Review existing policies first.
Kubernetes combines allows across policies. The chart cannot revoke a broader namespace rule.
Populate `networkPolicy` with bounded Kubernetes rules, each with explicit numeric ports and
nonempty `from` or `to` peers. Use `namespaceSelector` and `podSelector` together on the same
peer with nonempty `matchLabels`, or an approved `ipBlock.cidr`. Check overlap and post-NAT
addresses against the actual cluster. Standard NetworkPolicy cannot filter DNS names or paths.

- `dnsEgress` permits the resolver on UDP and TCP 53. `databaseEgress` permits PostgreSQL on
  its TCP port. Only these two lists reach the migration job. It has no inbound rules.
- `operatorEgress` permits approved issuer, provider, Accounts, receipt and dispatch origins
  as required. `supportEgress` covers only enabled public features such as member authentication
  and current ownership checks. Use dedicated destinations or enforcing egress gateways. The
  backend's direct HTTP clients do not rely on environment proxy variables.
- `operatorIngress` permits the private gateway on TCP 8080. `supportIngress` permits a separate
  public gateway only to the Support Pod. Use non-overlapping peers and actual separate controllers.
  Leave `probeIngress` empty for normal kubelet probes. For a CNI requiring extra probe sources,
  allow only trusted individual node addresses (`/32` or `/128`). These peers can reach the entire
  listener. Startup and liveness check `/health/live`. Readiness queries the corresponding tables
  at `/health/ready`. Never publish these probes.
- Require HTTPS-only listeners, trusted certificates, no path rewriting, and a private network
  boundary on both private routes. A TLS Secret and an ingress class alone cannot guarantee this.
  Deny unmatched hosts and paths. Disable edge caching and sensitive logging, including URLs,
  bodies, authorization headers and case keys. Apply rate and body limits before forwarding.

Enable individual chart routes under `ingress` only after rehearsal. Each needs `host`, `className`
and `tlsSecret`. The chart requires hardened mode to manage ingress. If you use external routing,
keep all three flags off and enforce the same allowlists.

| Route | Destination | API paths |
| --- | --- | --- |
| `operator` | Release service, private | Exact `/api/config`, prefixes `/api/instances` and `/api/cases` |
| `internal` | Release service, private products only | Prefix `/internal/support/v1` |
| `support` | Release service with `-support` suffix, public | Prefix `/api/support` |

The two private routes may share an origin with the same class and TLS Secret. In that case
they merge into one Ingress. Restrict the internal prefix to the product network at the gateway.
Support requires a separate host, controller class and TLS Secret. For each browser route set
`assets` to the exact root filenames from that image's build with a leading slash. The chart
adds exact `/` and `/index.html` and the static `/fonts` and `/media` prefixes. Never use a catch-all.
For example, inspect these lists from the corresponding build stage before packaging.

```sh
for surface in administrator support; do
  printf '%s\n' "$surface"
  find "spa/administration/dist/$surface/browser" -maxdepth 1 -type f ! -name index.html -printf '/%f\n' | sort
done
```

### Stage migrations and traffic

1. Review rendered objects and the schema diff on a disposable restore. Prepare a values file
   for the selected image with routes initially disabled. Freeze writers before an incompatible
   change. A pre-upgrade hook runs while older replicas can still be serving. Stop them first
   if the change is incompatible. Never use mixed versions for an incompatible transition.
2. For a first install or an upgrade needing new privileges, run the schema hook under a **new,
   disposable release name**. It creates no serving workload. Inspect the result before granting
   access. The hook installs its NetworkPolicy at weight -10 before the migration Job at -5.
   A failed Job blocks rollout and has no automatic retry. Preserve diagnostics before retrying.

   ```sh
   helm lint --strict charts/administration -f "$VALUES"
   helm template ops charts/administration -n operators -f "$VALUES"
   helm install ops-schema charts/administration -n operators -f "$VALUES" \
     --set migrationOnly=true --wait --timeout 6m
   ```

3. As the schema owner review and apply the [runtime grants](../charts/postgresql/access.sql)
   in the migrated database. Use libpq connection settings from your protected environment.
   Omit `-v support_role=ops_public` if there is no public site. The script resets the specified
   roles' table grants in the dedicated public schema. Confirm actual privileges after migration.
   The public server necessarily reads shared case records. The API enforces applicant visibility.
   Its role has no journal or decision-feed access. Keep that workload inside the data boundary.

   ```sh
   psql -X -v operator_role=ops_console -v support_role=ops_public -f charts/postgresql/access.sql
   helm uninstall ops-schema -n operators
   helm upgrade --install ops charts/administration -n operators -f "$VALUES" --wait --timeout 6m
   ```

4. The serving release repeats pending migrations idempotently. Test readiness, denied and
   read-only sign-in, a synthetic case, an authenticated product callback and private-only
   accessibility. Verify Support cannot reach operator routes, product services or the journal.
   Enable only the reviewed routes, rerender, then run the same Helm upgrade. Check TLS, actual
   ingress class, DNS and denied paths from both networks before publishing DNS or allowing traffic.
   For upgrades rotate browser asset lists with the image and use a maintenance window or a
   separately verified traffic switch. The chart cannot atomically replace cached browser assets.

Do not apply all output of `helm template` together through a generic manifest runner. That loses
hook ordering. A separate deployment controller must apply isolation, run and verify the migration
Job, check database grants and then start the servers before promoting routes. A Helm rollback
cannot undo committed database changes. On failure keep traffic closed and recover the database
and serving version together. Run `python3 -I -B -m unittest discover -s charts/tests` for the
offline Helm and Compose packaging checks.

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
  or `kubectl rollout restart deployment/ops -n operators` after changes, including key rotations.
  Never reuse an instance ID for another service. Removing a registration leaves its audit history intact.
- Verify a read-only account, a denied account and a permitted change on a test instance before enabling
  staff access. The [security policy](../SECURITY.md) describes remaining deployment responsibilities.

## Separate Support site

See [Support deployment and verification](support.md) for the opt-in second service, required
queue permissions, public fallback, service keys, current owner checks and delivery monitoring.

## Pause both surfaces before activation

Keep external routes closed throughout staging. Set the process environment variable
`ADMINISTRATION_STAGED=true` on **every** operator and public pod before starting either API
against the restored database. For Helm use `staged: true` with all three Ingress routes
disabled. For local Compose, export the variable before starting the services. Both methods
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
