# Keycloak operator sign-in

This example adds one disabled public client to a Keycloak 26.8 realm. Administration owns
the operator grants. Keycloak verifies the person and their second factor. No Accounts API,
product scopes, client secret or realm administrator credentials belong in the console.

**With the Accounts identity chart or its installer there is nothing to create.** The realm of Accounts 0.35 and later has both
clients and the sign-in flow. Give the console's and Support's origins in `realm.administration`
([Accounts' identity guide](https://github.com/jagveerllc/accounts/blob/main/identity/README.md#administration)) and continue
with [step 3](#3-verify-before-granting-write-access). The steps before it are for a realm that you manage yourself.

## 1. Create the browser flow

Use the same realm and issuer as Accounts. Each operator must have the same immutable `sub`
in both clients. A different realm or a pairwise subject mapper can cause the provider’s
admission and account deletion checks to identify the wrong person or deny access. Keep the
operator client, audience and MFA flow separate. Pre-enroll each operator’s password and
authenticator app through a verified process before granting access. Revoke grants during
factor recovery. Keycloak can offer enrollment when a required credential is missing.

In **Authentication → Flows**, create a basic flow named **Administrator MFA**. Add these
two conditional subflows in order. Within each, add both executions as **Required**.
Set the level and max age through the condition’s settings.

| Subflow | First execution | Level | Max age in seconds | Second execution |
| --- | --- | --- | --- | --- |
| Password | Condition - Level of Authentication | 1 | 0 | Username Password Form |
| Second factor | Condition - Level of Authentication | 2 | 0 | OTP Form |

Keep this flow specific to the new client. Leave out cookie and alternative sign-in paths
and any “user configured” condition that could skip OTP. The client requests and requires
level 2. Only completing the second subflow earns that level. If step-up authentication
or the built-in mappers below are unavailable, leave the client disabled.

Copy the new top-level flow UUID. An authenticated realm administrator can list the IDs
with `kcadm.sh get authentication/flows -r <realm> --fields id,alias`.

## 2. Render and import one client

From the repository root, run the offline tests and substitute the real origin and flow UUID.
The renderer uses only the Python 3 standard library. Use HTTPS in production. A development
installation can use `http://localhost:4200` for the SPA or `http://localhost:5290`
for the bundled console.

```sh
python3 -B -m unittest discover -s identity
python3 -B identity/render.py \
  --origin https://console.example.org \
  --browser-flow-id bb75e207-5279-492d-a31a-a5f903e58474 > administrator.json
```

Use **Clients → Import client** on the generated file. Keep the client disabled during review.
If a controller manages the realm, incorporate the client into its authoritative configuration.
A second realm import with a partial client list can remove other clients.

Check the **Browser flow** override points to **Administrator MFA**, minimum and default ACR
are both `2`, and PKCE requires S256. Both redirect URIs equal the console origin followed
by `/`. The web origin has no trailing slash. Check the effective access token mappers.

- The built-in `basic` scope supplies `sub` and the `AUTH_TIME` session note as numeric `auth_time`.
- The built-in `acr` scope uses `oidc-acr-mapper` for the achieved authentication level.
  Never hardcode either `acr` or `auth_time`.
- The dedicated audience mapper adds `administration-api` to access tokens only.

## 3. Verify before granting write access

Set `Administration.Authority` to the exact realm issuer, such as
`https://login.example.org/realms/installation`. Use `ClientId` of `administrator`, `Audience` of
`administration-api`, `RequiredAcr` of `2` and RS256 signing. Allow browser discovery and
token requests from the console origin. Start with a read-only grant for one test user’s
immutable `sub`. Enable the client and test in an isolated installation.

The offline tests check the client file only. Confirm that a fresh sign-in requires both
factors even after an existing realm login. Canceling OTP must leave the console inaccessible.
An unassigned user must receive no instance data. With a test write grant, confirm that a
change after `RecentSignInMinutes` (15) requires a new interactive sign-in and a new review. A refresh
must preserve the original authentication time. Disable the client if any check fails.

## Optional Support sign-in

Use the same subject identifiers as Accounts, with a separate public origin and client.

```sh
python3 identity/render.py --support --origin https://help.example.org > support-client.json
```

Review this disabled client in the realm. Verify exact redirect and logout URLs, code flow with S256,
the `support-api` access token audience and absence of administrator scopes. Enable the client after
review and set `Support:MemberClientId` to `support` on the public deployment. Test a real sign-in,
sign-out and rejection of Support tokens at the operator API. Guest access works without this client.
