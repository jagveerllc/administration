# Changes

## Unreleased

- Added separate guest and member Support, per-queue operator permissions, case history, appeal
  review, escalation clocks, holds, opt-in redaction and a durable notification queue.
- Added versioned item reports, effective visibility decisions and acknowledgments over private
  service routes. Added bounded provider action forms and optional Support for Compose and Helm.

- Added the operator console and API, the v1 provider registry, scoped grants and a PostgreSQL journal.
- Added self-hosting options for Compose and Helm, a Keycloak operator client example and a local bulletin board.
- An installation can now delegate editorial selections to the console. This requires an updated provider,
  reviewed manifest, separate service key and matching operator grants. Enable delegation on the provider
  only after validating the new setup.
