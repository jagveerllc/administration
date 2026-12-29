# Security policy

## Reporting a vulnerability

Please **do not** report security vulnerabilities through public issues,
discussions or pull requests.

Report them privately through GitHub:
[Report a vulnerability](https://github.com/jagveerllc/administration/security/advisories/new)
(the repository's **Security** tab → **Advisories** → **Report a
vulnerability**). If you can't open the form, write to
[info@jagveer.com](mailto:info@jagveer.com).

Please include:

- the affected version or revision and how Administration is deployed,
- a description of the issue and its impact,
- steps to reproduce or a proof of concept, with made-up people and cases,
- any suggested fix.

Never send operators' identities, access tokens, keys or real case material.

You can expect an acknowledgement within a few days and an assessment within
two weeks. We'll keep you updated, coordinate a fix and a release, and credit
you in the advisory unless you prefer otherwise. Please give us a reasonable
time to release a fix before disclosing the issue publicly.

## Supported versions

Security fixes are made in the latest release. Older versions aren't patched;
upgrade to the latest release to get fixes.

## Scope and hardening notes

In scope: the console, Support, the private API and the workers, the container
image, the Helm chart, the Compose file, the sign-in clients in `identity/` and
the tools in this repository. Report a problem in a connected app to that app.

Deployment choices that matter for security:

- Give the console a host of its own, a sign-in client of its own and a second
  factor, and put it behind your private entrance if you have one. Never give it
  the host of Support.
- Never publish port 8081. The apps call it, and the readiness probe is there.
- Grant each operator only what they need, by their exact subject. A service
  checks the operator again, so revoke urgent access there first.
- Keep keys in a Secret, one for each service, queue and purpose. A stolen key
  of a provider can order that service's delegated changes: remove its
  registration, turn delegation off in that service, change the key on both
  sides, restart every replica, and compare the journal with the service's
  receipts.
- What people write in a report, and the copies of what they reported, are
  untrusted and private. They are shown as text, to the reviewers of the queue
  only.
- Give the two sites separate database logins
  ([grants](docs/self-hosting.md#database-and-credentials)).
