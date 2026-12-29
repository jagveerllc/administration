# Try two bulletin boards

This loopback-only Node.js 22 example is for local development. It has one bulletin per instance. Every restart discards the pin and its receipt. Never expose it publicly or use it for production. A deployed provider must persist its state and receipts together, authorize each operator against current policy and serve over private HTTPS.

Run the self-contained tests from the repository root with `node --test examples/bulletin.test.mjs`. They generate fresh keys and need no identity service.

## Connect to the console

Run the API on the same machine in Development with a disposable database, your [operator client](../identity/README.md) and a private copy of [registration.json](registration.json). Set the issuer, source URL and exact operator subject from your development identity provider.

1. For each board, generate a separate key with `openssl rand -base64 32`. Save each value in its own provider entry as `SigningKey`. Keep the copy outside source control.
2. Review [manifest.json](manifest.json). The south board changes only the instance ID. In separate Bash terminals, run the commands below with the appropriate subject and key. For the second terminal change `north` to `south` and `5401` to `5402`.
3. Match each entry's `Id`, `Origin` and `ManifestSha256` to the server's startup output. Give each board a distinct display name. Grant `bulletins.read` on both boards and `bulletins.pin` on north alone.
4. Point the API's `ADMINISTRATION_CONFIG` at the private copy and restart it. Sign in, select north, search for “meeting” and pin the notice with a reason. The pin action disappears. South still has an unpinned bulletin with the same item ID, and its read-only grant hides the action.
5. Remove south from the registration, restart the API and sign in again. Only north should appear.

```bash
export INSTANCE_ID=north PORT=5401 OPERATOR_SUBJECT=your-local-operator-subject
read -rs -p 'Board signing key: ' SIGNING_KEY
echo
SIGNING_KEY="$SIGNING_KEY" node examples/bulletin.mjs
unset SIGNING_KEY
```

Use a fresh test request after restarting the demo. The Administration database retains its own audit entries even when this provider resets.
