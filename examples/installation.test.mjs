// Exercise a single compiled host over real loopback HTTP with two independent providers.
// The temporary issuer trusts only the key generated for this test.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { bulletin } from './bulletin.mjs';

const database = process.env.ADMINISTRATION_TEST_POSTGRES;
const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');

test('one console manages two boards, applies a change once and retires a board',
  { skip: !database, timeout: 60000 }, async t => {
    async function listen(server) {
      server.listen(0, '127.0.0.1');
      t.after(() => server.close());
      await once(server, 'listening');
      return 'http://127.0.0.1:' + server.address().port;
    }

    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const kid = 'test-only';
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' };
    const authority = await listen(createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(req.url === '/keys' ? { keys: [jwk] }
        : { issuer: authority, jwks_uri: authority + '/keys' }));
    }));
    const sub = randomUUID();
    const now = Math.floor(Date.now() / 1000);
    const payload = encode({ iss: authority, sub, aud: 'administration-api', azp: 'administrator',
      acr: '2', auth_time: now, iat: now, exp: now + 180, typ: 'Bearer' });
    const input = encode({ alg: 'RS256', kid }) + '.' + payload;
    const token = input + '.' + sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url');

    async function board(id, editable) {
      const key = randomBytes(32).toString('base64');
      const { server, digest } = bulletin({ INSTANCE_ID: id, SIGNING_KEY: key, OPERATOR_SUBJECT: sub });
      return { Id: id, Name: id, Origin: await listen(server), ManifestSha256: digest, SigningKey: key,
        Grants: [{ Subject: sub, Permissions: editable ? ['bulletins.read', 'bulletins.pin'] : ['bulletins.read'] }] };
    }
    const north = await board('north', true);
    const south = await board('south', false);

    async function run(providers) {
      const env = { PATH: process.env.PATH, HOME: process.env.HOME, DOTNET_ROOT: process.env.DOTNET_ROOT,
        ASPNETCORE_ENVIRONMENT: 'Development', ASPNETCORE_URLS: 'http://127.0.0.1:0',
        ConnectionStrings__Administration: database, Administration__Authority: authority,
        Administration__SourceUrl: 'https://source.example.org/test' };
      function setting(prefix, value) {
        if (typeof value === 'string') env[prefix] = value;
        else for (const [key, child] of Object.entries(value)) setting(prefix + '__' + key, child);
      }
      setting('Administration__Providers', providers);
      const child = spawn('dotnet', ['Administration.Api.dll'], {
        cwd: new URL('../backend/Administration.Api/bin/Release/net10.0/', import.meta.url),
        env, stdio: ['ignore', 'pipe', 'inherit']
      });
      const stop = async () => {
        if (child.exitCode !== null || child.signalCode) return;
        const exit = once(child, 'exit');
        child.kill();
        await exit;
      };
      t.after(stop);
      const base = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', () => reject(new Error('API exited before listening')));
        child.stdout.on('data', chunk => {
          const url = /Now listening on: (http:\/\/127\.0\.0\.1:\d+)/.exec(String(chunk));
          if (url) resolve(url[1]);
        });
      });
      const call = (path, body) => fetch(base + '/api/instances/' + path, {
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        method: body ? 'POST' : 'GET', body: body && JSON.stringify(body)
      });
      return { stop, call };
    }

    const { stop, call } = await run([north, south]);
    const list = 'resources/bulletins';
    const pin = list + '/actions/pin';
    const reviewed = await (await call('north/manifest')).json();
    assert.equal(reviewed.manifestSha256, north.ManifestSha256);
    const item = (await (await call('north/' + list + '?q=meeting')).json()).items[0];
    assert.deepEqual(item.actions, ['pin']);
    const change = { requestId: randomUUID(), itemId: item.id, revision: item.revision,
      reason: 'Announce meeting', manifestSha256: reviewed.manifestSha256 };
    const receipts = await Promise.all([call('north/' + pin, change), call('north/' + pin, change)]);
    for (const result of receipts) {
      assert.equal(result.status, 200);
      assert.equal((await result.json()).revision, 'v2');
    }
    assert.equal((await call('north/' + pin, { ...change, reason: 'Different' })).status, 409);
    const peer = (await (await call('south/' + list)).json()).items[0];
    assert.equal(peer.id, item.id);
    assert.equal(peer.revision, 'v1');
    assert.deepEqual(peer.actions, []);
    assert.equal((await call('south/' + pin, { ...change, manifestSha256: south.ManifestSha256 })).status, 404);
    await stop();
    const restarted = await run([north]);
    assert.equal((await restarted.call('south/manifest')).status, 404);
    const replay = await restarted.call('north/' + pin, change);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).revision, 'v2');
  });
