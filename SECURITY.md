# Security

Please report security problems privately through [GitHub Security Advisories](https://github.com/jagveerllc/administration/security/advisories/new).
If private reporting is unavailable, use the maintainer contact on the organization profile to ask for
a secure channel. Include the affected revision, deployment method, impact and reproduction with synthetic data.
Keep operator identities, live access tokens, credentials and customer data out of reports and public issues.

This development release is for controlled evaluation. Use a private operator origin, a separate OIDC client,
verified MFA, short-lived access tokens and exact operator grants. Review the [deployment checklist](docs/self-hosting.md).
Only approve services and data that reviewers are authorized to see. Provider endpoints must remain private
and independently enforce admission, instance isolation, revocation, revision checks and retry safety.

A compromised provider key can authorize that instance's delegated functions. Remove the affected registration,
disable delegation at that provider, rotate the key at both ends, restart all replicas, and reconcile affected
actions against audit logs and provider receipts. Revoke active sessions after an identity incident.
