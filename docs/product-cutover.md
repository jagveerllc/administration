# What each product hands over

What an app hands over is two separate settings. `Administration:Enabled` delegates product
curation in Ayrport and Biostox (each app's `docs/configuration.md`). `AdministrationSupport:Enabled` routes reports and bugs to a
private [Support queue](support.md) (**Reports** in each app's `docs/shared-settings.md`). Enabling one leaves the other unchanged.
Use a separate signing key and queue key per instance.

| Product | Delegated product actions | Support item kinds | Local access to preserve |
| --- | --- | --- | --- |
| Ayrport | Feature or withdraw eligible titles. Optionally manage jams and entries. | `title`, `comment`, `collection` | Workspace publishing, discussion management, jam entry and voting under their existing rules |
| Biostox | Review suggestions and name matches, hide and restore catalog entries | None, bugs only | Workspace catalog use and suggestions |
| Arxtic | No instance curation provider | `page` | Document sharing, workspace credentials and templates |
| Caxadia | No instance curation provider | `post`, `space` | Space moderators manage membership and posts within their Space |
| Chaox | No instance curation provider | `simulation`, `comment` | Workspace management and local comment controls |
| Xygnal | No instance curation provider | None, bugs only | Workspace approvals, products and connected accounts |

Keep profile restrictions and membership checks in Accounts. A workspace or Space role
alone grants no access to the operator desk. Apply product visibility restrictions even when
an item has an existing public link. Verify independent profile holds after an item release.

## Before reopening access

1. Inventory every legacy operator, curator and publishing allowlist. Review new assignments
   independently. Configure [private provider routes](providers.md), pin each manifest and grant
   only the required actions. Restrict `/internal/` to the service network. Freeze the old queue,
   reconcile [legacy cases](migration.md) and test each feed before handing over reports.
2. Remove `Catalogs:Curators` in Biostox. In Ayrport, `Operator:Subjects` keeps read access to hidden titles
   for handling reports, and nothing else once Administration is on. Remove who doesn't need that. Set the approved
   `Administration:Subjects` on each provider. Replace every replica and refresh browser sessions.
   An old replica can still honor its previous settings. A failed private service must leave
   the delegated product controls unavailable.
3. In Ayrport, check a former operator and a delegated subject using ordinary sign-in.
   Neither should see feature controls, manage jams or preview future themes. Test the former featured and jam write routes, then an editor
   removing their own entry. Set `Administration:JamsEnabled` separately and pin the matching
   manifest. During a founding catalog release, jams stay unavailable. The
   `FoundingCatalog` workspace, publisher and automation lists restrict publication in addition
   to normal rights. A curation grant cannot override those restrictions.
4. In Biostox, verify `GET /api/me` returns `catalogCurator: false`, both curation pages redirect
   and the old `/api/curation` routes cannot list or change records. Submit a suggestion as a
   workspace member. Confirm that a signed, authorized review works and an unsigned attempt fails.
5. Run the [response rehearsal](response.md) with assigned operators and ordinary members.
   Record the reviewed manifest, operator list, denial tests, queue acknowledgments and effective
   visibility per instance. Preserve provider receipts across rollbacks. Review any proposed
   local grants again before returning to standalone curation. Keep retired report writers off.
