# Contributing

Use .NET 10, Node 22.22.3+ or 24.15+, npm Python 3.11+ and OpenSSL. Run these checks from a clean checkout.

```sh
dotnet restore backend/Administration.slnx --locked-mode
dotnet test backend/Administration.slnx --no-restore
node --test examples/bulletin.test.mjs
python3 -B -m unittest discover -s identity
python3 -I -B -m unittest discover -s tools/relay
python3 -I -B -m unittest discover -s tools/inspection
python3 -I -B -m unittest discover -s tools/privacy
cd spa/administrator
npm ci
npm run typecheck
npm run lint
npm run format:check
npm test -- --watch=false
npm run build
```

The default API tests use SQLite. For PostgreSQL migration and integration tests set
`ADMINISTRATION_TEST_POSTGRES` to a **disposable** database. The tests apply migrations
and write synthetic data. Do not point them at an installation database.
After running the tests in Release mode, use `node --test examples/installation.test.mjs` with the same
database to verify real HTTP dispatch, concurrent retries and instance removal across an API restart.

To develop with a real issuer, follow [identity setup](identity/README.md) and the
[bulletin walkthrough](examples/README.md). Set `ASPNETCORE_ENVIRONMENT=Development`,
`ConnectionStrings__Administration` to a local test database and `ADMINISTRATION_CONFIG`
to an absolute path outside the checkout. In one shell run the following.

```sh
dotnet run --project backend/Administration.Api -- migrate
dotnet run --project backend/Administration.Api -- --urls http://localhost:5290
```

Run `npm start` in `spa/administrator` in another shell. Use the root of
`http://localhost:4200/` for the sign-in callback. The Angular dev server proxies API requests.

Keep product-specific rules in providers. Include a denied case and retry behavior for new operations.
Keep labels translatable, preserve keyboard access and test narrow and wide layouts. Use synthetic
examples without credentials. Contributions are under the [project license](LICENSE).
