#!/usr/bin/env bash
# What the chart must do. The functions are those of every chart's checks (assert.sh).
# shellcheck source=charts/administration/ci/assert.sh
. "$(dirname "${BASH_SOURCE[0]}")/assert.sh"

hosted_values=(-f "$ci/hosted-values.yaml")
default=$(render)
hosted=$(render "${hosted_values[@]}")
ingress=$(render -f "$ci/ingress-values.yaml")
console=$(doc Deployment t-administration-backend <<<"$hosted")
support=$(doc Deployment t-administration-support <<<"$hosted")
job=$(doc Job t-administration-migrate <<<"$hosted")

echo "# Settings"

expect_refused "operators sign in somewhere" "/config/administration/authority" --set config.administration.authority=
expect_refused "the database is yours" "externalDatabase.host is required" --set externalDatabase.host=
expect_refused "...and the chart brings none" "/postgresql/enabled" --set postgresql.enabled=true
expect_refused "so is the Secret" "secrets.existingSecret is required" --set secrets.existingSecret=
expect_refused "a key has no place in values" "/config/administration/providers/0/signingKey" "${hosted_values[@]}" \
  --set config.administration.providers[0].signingKey=x
expect_refused "...nor has the dispatch key" "/config/support/dispatchKey" --set config.support.dispatchKey=x
expect_refused "a setting has one place" "config.extraAppSettings.Support: set it in its own value instead" --set config.extraAppSettings.Support.Enabled=true
expect_refused "an unknown value is refused" "additional properties" --set config.unknown=x
file=$(doc ConfigMap t-administration <<<"$hosted")
expect_has "both servers read one file" "$file" '"Administration": {' '"Support": {' '"soleReviewer": true' '"knownNetworks": [' '"forwardLimit": 2'
expect_lacks "...without a secret" "$file" "signingKey" "serviceKey" "ownerKey" "dispatchKey"
for part in backend support; do
  pod=$(doc Deployment "t-administration-$part" <<<"$hosted")
  expect_has "$part mounts it and restarts with it" "$pod" "mountPath: /app/config" "checksum/config:"
  expect_has "$part never migrates the database" "$pod" "name: Database__Migrate" 'value: "skip"'
  expect_has "$part reads the password from the Secret" "$(doc Deployment "t-administration-$part" <<<"$ingress")" "name: Database__Password" \
    "name: administration-secrets" "key: database-password" 'value: "administration"'
done
expect_has "extra settings join them" "$(rendered --set config.extraAppSettings.Logging.LogLevel.Default=Debug | doc ConfigMap t-administration)" '"Default": "Debug"'
expect_has "extra environment reaches the console" "$console" "name: Logging__LogLevel__Default"
expect_has "staged stops both" "$(doc Deployment t-administration-backend <<<"$ingress")" "name: ADMINISTRATION_STAGED" 'value: "true"'
expect_has "...Support too" "$(doc Deployment t-administration-support <<<"$ingress")" "name: ADMINISTRATION_STAGED" 'value: "true"'

echo "# Each server has its own keys"

# "variable key optional" of a Deployment's keys.
keys() { awk '/- name: / { name = $3 } /^ +key: / { key = $2 } /optional: / { print name, key, $2 }' | grep -v '^Database__'; }
expect_same "the console's" "Administration__Providers__0__SigningKey north-signing-key false
Administration__Providers__1__SigningKey south-signing-key false
Support__Queues__0__ServiceKey accounts-support-key false
Support__Queues__0__Receipts__0__Key accounts-account-deletion-receipt-key false
Support__Queues__1__ServiceKey north-support-key false
Support__Queues__2__ServiceKey south-support-key true
Support__Review__ReviewerKey support-reviewer-key false
Support__DispatchKey support-dispatch-key false" "$(keys <<<"$console")"
expect_same "...and Support's one" "Support__Ownership__OwnerKey support-ownership-key false" "$(keys <<<"$support")"
expect_has "the console is the operators' surface" "$(variable backend ADMINISTRATION_SURFACE "${hosted_values[@]}")" "value: operator"
expect_has "...and Support the public one" "$(variable support ADMINISTRATION_SURFACE "${hosted_values[@]}")" "value: support"
expect_has "NOTES names them all" "$(notes "${hosted_values[@]}")" 'existing Secret "administration-secrets"' "- database-password" "- console-database-password" "- support-database-password" "- north-signing-key" \
  "- south-support-key (if that queue's product sends bug reports)" "- support-ownership-key" "http://t-administration-api.ns.svc.cluster.local:8080"
expect_same "Support is off by default" "" "$(doc Deployment t-administration-support <<<"$default")$(doc Service t-administration-support <<<"$default")"
expect_refused "...and needs its section" "support.enabled needs config.support.enabled" --set support.enabled=true
expect_refused "...which describes the console" "leave out public" "${hosted_values[@]}" --set config.support.public=true

echo "# The database"

expect_has "a Job sets it up before each release" "$job" "helm.sh/hook: pre-install,pre-upgrade" "name: Database__Migrate" 'value: "only"' \
  'value: "postgres.example.internal"' "serviceAccountName: administration-migrate-staging" "name: Database__MaxPoolSize" 'value: "4"'
expect_lacks "...with the database's settings alone" "$job" SigningKey ServiceKey ADMINISTRATION_
expect_same "database.migrate=skip leaves that to you" "" "$(rendered --set database.migrate=skip | doc Job t-administration-migrate)"
expect_refused "the Job's ServiceAccount is its own" "must differ from serviceAccount.name" "${hosted_values[@]}" \
  --set database.migrationJob.serviceAccount.name=administration-staging
expect_has "the console can have a login of its own" "$console" 'value: "ops-console"' "key: console-database-password" "name: administration-secrets"
expect_has "...and Support another" "$support" 'value: "ops-support"' "key: support-database-password"
expect_lacks "...without the Job's password" "$console$support" "key: database-password"
expect_has "the Job keeps the owner's, and gives the two their rights" "$job$(doc ConfigMap t-administration-migrate <<<"$hosted")" \
  'value: "administration"' "key: database-password" '"Console": "ops-console"' '"Support": "ops-support"'
expect_lacks "...if there are any" "$(doc ConfigMap t-administration-migrate <<<"$default")" DatabaseAccess
expect_has "their passwords can be in the database's Secret" "$(deployment support "${hosted_values[@]}" --set externalDatabase.existingSecret=db)" \
  "name: db" "key: support-database-password"
expect_refused "no two share a login" "need different usernames" "${hosted_values[@]}" --set externalDatabase.support.username=administration

echo "# Pods"

for manifests in "$default" "$hosted" "$ingress"; do
  containers=$(grep -cE '^ +image: ' <<<"$manifests")
  expect_same "no container gains rights or writes to its image" "$containers $containers" \
    "$(grep -c 'allowPrivilegeEscalation: false' <<<"$manifests") $(grep -c 'readOnlyRootFilesystem: true' <<<"$manifests")"
  expect_same "there is one image" "image: registry.example.org/administration-backend:0.1.0" "$(grep -E '^ +image: ' <<<"$manifests" | sed 's/^ *//' | sort -u)"
  expect_lacks "no pod has a Kubernetes token" "$manifests" "automountServiceAccountToken: true"
done
for part in backend support; do
  pod=$(deployment "$part" "${hosted_values[@]}")
  expect_has "$part answers the readiness probe on the internal port" "$(tr -s ' \n' ' ' <<<"$pod")" \
    "name: internal protocol: TCP" "path: /health/ready port: internal"
  expect_has "a new $part pod is ready for a while before an old one stops" "$pod" "minReadySeconds: 30" "maxUnavailable: 0" "preStop:" "seconds: 60"
  expect_refused "...which has time to finish" "$part.terminationGracePeriodSeconds must be longer" "${hosted_values[@]}" --set "$part.terminationGracePeriodSeconds=60"
  expect_has "...and is spread by a disruption budget" "$(doc PodDisruptionBudget "t-administration-$part" <<<"$hosted")" "app.kubernetes.io/component: $part"
done
pin=sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
expect_has "the image can be pinned for both" "$(deployment support "${hosted_values[@]}" --set "backend.image.digest=$pin")" "image: registry.example.org/administration-backend@$pin"
expect_refused "...and needs a registry" "global.imageRegistry is required" --set global.imageRegistry=
expect_has "objects of your own are rendered" "$(doc ConfigMap t-extra <<<"$hosted")" "EXTRA: rendered with tpl"

echo "# Routes"

expect_has "the console has its host" "$(doc HTTPRoute t-administration-backend <<<"$hosted")" "- admin.example.org" "name: t-administration-backend" "value: /"
expect_lacks "...and Support another" "$(doc HTTPRoute t-administration-backend <<<"$hosted")" support
expect_has "...with the public server" "$(doc HTTPRoute t-administration-support <<<"$hosted")" "- support.example.org" "name: t-administration-support"
expect_has "an Ingress does the same" "$(doc Ingress t-administration <<<"$ingress" | tr -s ' \n' ' ')" \
  'host: "admin.example.org" http: paths: - path: / pathType: Prefix backend: service: name: t-administration-backend port: number: 8080' \
  'host: "support.example.org" http: paths: - path: / pathType: Prefix backend: service: name: t-administration-support port: number: 8080'
routes=$(doc HTTPRoute t-administration-backend <<<"$hosted")$(doc HTTPRoute t-administration-support <<<"$hosted")$(doc Ingress t-administration <<<"$ingress")
expect_lacks "nothing routes the products' API" "$routes" t-administration-api 8081 internal
expect_has "...which has a Service of its own" "$(doc Service t-administration-api <<<"$hosted")" "targetPort: internal" "type: ClusterIP" "component: backend"
expect_same "the console can stay unrouted" "" "$(rendered "${hosted_values[@]}" --set-json 'httpRoute.hostnames=[]' | doc HTTPRoute t-administration-backend)"
expect_refused "the two never share a host" "need hosts of their own" "${hosted_values[@]}" --set 'support.hostnames={admin.example.org}'
expect_refused "there is one entrance" "Enable either ingress or httpRoute" "${hosted_values[@]}" -f "$ci/ingress-values.yaml"
expect_refused "a route needs its Gateway" "httpRoute.parentRefs" --set 'httpRoute.enabled=true,httpRoute.hostnames={admin.example.org}'
expect_refused "...and a host" "A route needs a host" --set 'httpRoute.enabled=true,httpRoute.parentRefs[0].name=g'

echo "# Network policies"

expect_has "both servers and the Job reach the same few places" "$(policy egress "${hosted_values[@]}")" "- backend" "- support" "- migrate" \
  "kubernetes.io/metadata.name: accounts" "cidr: 0.0.0.0/0" "- 169.254.0.0/16" "port: 53"
expect_lacks "...the internet only if you allow it" "$(policy egress --set networkPolicy.allowExternalEgress=false)" ipBlock
expect_has "the console alone reaches the products" "$(policy backend-egress "${hosted_values[@]}")" "component: backend" "kubernetes.io/metadata.name: north"
expect_has "the products reach the internal port" "$(policy api-ingress "${hosted_values[@]}")" "kubernetes.io/metadata.name: north" "port: 8081" "component: backend"
expect_same "...once you name them" "" "$(policy api-ingress)"
for part in backend support; do
  expect_has "the proxies in front reach $part" "$(doc NetworkPolicy "t-administration-$part-ingress" <<<"$ingress")" "ingress-nginx" "port: 8080"
  expect_lacks "...and not its internal port" "$(doc NetworkPolicy "t-administration-$part-ingress" <<<"$ingress")" 8081
done

finish
