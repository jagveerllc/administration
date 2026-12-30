# Register a provider

A provider publishes a small JSON manifest and implements the related private HTTP operations.
The console renders a list, search, pagination and confirmation for each permitted action. The manifest can also
[say where each of them belongs](#arrange-what-the-console-shows).
Use a new protocol revision for a different interaction. Never return scripts, remote templates or
arbitrary action URLs. See the [v1 schema and exchange examples](https://github.com/jagveerllc/packages/blob/main/docs/administration.md)
and the [local bulletin example](../examples/README.md).

## Review the version that will execute

Obtain the actual UTF-8 manifest bytes from a trusted build or directly from the private provider.
Read its labels, actions, eligibility rules and data exposure. Use the offline command from the
repository root to validate it and identify the available permission names.

```sh
dotnet build backend/Administration.slnx
dotnet backend/Administration.Api/bin/Debug/net10.0/Administration.Api.dll inspect north examples/manifest.json
```

The digest covers the exact bytes, including whitespace and trailing newlines. The command contacts
no external service and makes no approval decision. Pin the digest and the permanent instance ID
together in the backend registration. Give operators only the necessary subset of permissions.
The API repeats discovery before listing and executing. An unexpected digest disables that instance: the console says that the
service is being updated and asks again every 30 seconds. Register a new digest together with the service's new version to keep that short.
A changed approval requires refreshing the browser's review. Remove a grant or instance by updating
the registration, rolling all replicas and checking that the old operator can no longer act.

## Arrange what the console shows

An operator finds a service in the menu at the top and its resources in the menu beside the page. These optional fields sort them,
and grant nothing. The [protocol](https://github.com/jagveerllc/packages/blob/main/docs/administration.md#how-the-console-arranges-a-resource)
has their exact rules.

* `group` of a resource is the heading that it stands under in the menu.
* `views` of a resource are its tabs, such as what waits for a decision and what was decided. The console sends the ID of the open tab
  as `view`. Administration refuses one that the approved manifest doesn't name.
* `queue: true` of a view says that its records wait for an operator. The console counts those with an action, and shows the number on
  the overview, in both menus and on the tab. It asks for the view's first page each time, so keep that quick.
* `kind` of an action puts it where people expect it: `create` above the list, `approve` and `reject` side by side at the end of a
  record, and `remove` apart from all others, in red. An action without a kind is an ordinary change.
* `type: "link"` of a column opens its value in a new tab, from the record. Give it only `https` addresses that your service makes
  itself, never one that a person wrote. Anything else stays text.

The first column names a record: it is the heading of the record's window and the first thing in its row. An `approve` without `fields`
whose `requiresReason` is false is sent with one click from the record. So give the record everything that the decision needs, each
fact in a column of its own.

## Implement the endpoints

Serve the following paths under `/internal/administration/v1/` on a private HTTPS origin. Do not
follow or return redirects. Successful calls return 200 and `application/json`. Keep responses
within 512 KiB. Prefer a small page and opaque cursor. The caller caps requests at ten seconds.

| Method and relative path | Signed capability | Result |
| --- | --- | --- |
| `GET manifest` | `manifest` | A v1 manifest for this instance |
| `GET resources/{resource}?q=…&view=…&cursor=…` | `{resource}.read` | Items, revision tokens, available actions and nullable `nextCursor` |
| `POST resources/{resource}/actions/{action}` | `{resource}.{action}` | An applied receipt with the request ID and resulting revision |

The backend sends a new HS256 bearer for each request. Verify the signature against this instance's
own key. Require issuer and authorized party `administration`, audience `administration:<instance-id>`,
exact `instance`, the delegated operator in `sub`, the matched `capability`, a unique `jti` and
valid `iat`, `nbf`, `exp` with lifetime at most 45 seconds. Authenticate the service separately
from any customer token. Reject browser credentials. Recheck operator admission and deletion at
the service, including for retries.

For reads and changes require `manifest_sha256` equal to the lowercase SHA-256 hex digest of
the served manifest. Administration also signs two claims for the selected resource.

* `resource_permissions` lists the operator's action IDs for this resource in ordinal order,
  separated by spaces, including `read`. The routed capability remains mandatory. Intersect
  these actions with local permission checks before offering or executing a compound action.
  For example, approving a field removal requires both `approve` and `clear`.
* `resource_grants_sha256` is an opaque lowercase SHA-256 digest of the approved manifest pin,
  the resource prefix and the sorted console assignments for this resource. It lets a provider
  detect changes to the proposer's authorization without receiving the staff list.

Accounts requires both claims on resource requests. Deploy Administration first, then Accounts.
Other providers that authorize only the single routed capability can ignore the extra claims.
For writes, also require `body_sha256` for the exact JSON request bytes
and `request_id` matching the body's UUID. Validate before acting. The browser includes a reviewed
`manifestSha256` in its request to the console. Only the following fields go to the provider.

```json
{
  "itemId": "42",
  "revision": "v1",
  "reason": "Scheduled meeting notice",
  "requestId": "79018cf1-f962-4065-a004-87b659557ea1"
}
```

Restrict query length to 100 and cursor length to 512 characters. Use at most 100 distinct items per page.
Every item supplies one text value per declared column and currently allowed actions. Keep item IDs
and revisions within 128 ASCII letters, digits, underscores and hyphens. Require a reason for changes
where the manifest declares it and limit reasons to 500 characters.

## Make retries safe

The provider must serialize changes for the same UUID across replicas. Under that lock, authenticate
and authorize the operator, compare the full original intent and replay an identical committed receipt
**before checking** a revision that the first call may already have changed. Reject altered reuse.
For a new request, check eligibility, revision and permissions inside the transaction that persists
the action and its receipt. Concurrent identical retries can arrive while an outcome is unknown.

```json
{"requestId":"79018cf1-f962-4065-a004-87b659557ea1","status":"applied","message":"Pinned.","revision":"v2"}
```

Reserve 400, 403, 404 and 409 for definitive invalid, forbidden, unavailable or conflicting requests.
A timeout or ambiguous failure remains unresolved until the same request can be retried or reconciled.
Suppress credentials, search terms, private data and reasons in logs.
