# Contributing

Use .NET 10, Node 22.22.3+ or 24.15+, npm, Python 3.11+ and OpenSSL. Packaging checks use Helm and Docker Compose. Run these checks from a clean checkout.

```sh
dotnet restore backend/Administration.slnx --locked-mode
dotnet test backend/Administration.slnx --no-restore -c Release
node --test examples/bulletin.test.mjs tools/legacy-items/mapping.test.mjs tools/evidence/evidence.test.mjs
python3 -B -m unittest discover -s identity
python3 -I -B -m unittest discover -s tools/relay
python3 -I -B -m unittest discover -s tools/inspection
python3 -I -B -m unittest discover -s tools/privacy
python3 -I -B -m unittest discover -s charts/tests
cd spa/administration
npm ci
npm run typecheck
npm run lint
npm run format:check
npm test -- --watch=false
npm run test:support -- --watch=false
npm run build
npm run build:support
```

The default API tests use SQLite. For PostgreSQL migration and integration tests set
`ADMINISTRATION_TEST_POSTGRES` to a **disposable** database. The tests apply migrations
and write synthetic data. Do not point them at an installation database.
After running the tests in Release mode, use `node --test examples/installation.test.mjs` with the same
database to verify real HTTP dispatch, concurrent retries and instance removal across an API restart.
Set `TEST_STATIC=1` after building both sites to include their public and operator routes.
Run the [migration rehearsal](docs/migration.md) and [recovery drill](docs/recovery.md)
against isolated databases before accepting storage changes.

### Optional provider tests

For a coordinated release, place matching provider checkouts beside this directory.
Verify the pinned SDK packages are available first. From the Administration checkout,
run each supported pair separately with .NET 10. Set the provider's test connection
(`ACCOUNTS_TEST_POSTGRES` or `AYRPORT_TEST_POSTGRES`) as well as
`ADMINISTRATION_TEST_POSTGRES` for the PostgreSQL run. Use only disposable test services
with permission to create temporary databases.

```sh
dotnet test ../accounts/test/administration/AccountsAdministrationInterop.csproj -c Release
dotnet test ../ayrport/test/administration/AdministrationInterop.csproj -c Release
```

The first pair exercises profile reports, restriction delivery and the account deletion receipt.
The second exercises title curation, signed reporting and player-visible decisions with simulated
membership. Both pairs use test identities and in-process HTTP. Test real identity, network
policy, caching and the individual production integrations separately before a release.
These sibling projects are optional and are outside the standalone build.

To develop with a real issuer, follow [identity setup](identity/README.md) and the
[bulletin walkthrough](examples/README.md). Set `ASPNETCORE_ENVIRONMENT=Development`,
`ConnectionStrings__Administration` to a local test database and `ADMINISTRATION_CONFIG`
to an absolute path outside the checkout. In one shell run the following.

```sh
dotnet run --project backend/Administration.Api -- migrate
dotnet run --project backend/Administration.Api -- --urls http://localhost:5290
```

Run `npm start` in `spa/administration` in another shell. Use the root of
`http://localhost:4200/` for the sign-in callback. The Angular dev server proxies API requests.

Keep product-specific rules in providers. Include a denied case and retry behavior for new operations.
Keep labels translatable, preserve keyboard access and test narrow and wide layouts. Use synthetic
examples without credentials. Contributions are under the [project license](LICENSE).
