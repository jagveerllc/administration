// Exercise a single compiled host over real loopback HTTP with two independent providers.
// The temporary issuer trusts only the key generated for this test.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, symlink, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

    const queue = 'items-' + randomUUID().replaceAll('-', '');
    const machineKey = randomBytes(32).toString('base64');
    const root = await mkdtemp(join(tmpdir(), 'administration-surfaces-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const browser = name => new URL('../spa/administrator/dist/' + name + '/browser/', import.meta.url);
    if (process.env.TEST_STATIC) {
      await symlink(browser('administrator'), join(root, 'wwwroot'));
      await symlink(browser('support'), join(root, 'support'));
    }
    async function run(providers, guest = false) {
      const env = { PATH: process.env.PATH, HOME: process.env.HOME, DOTNET_ROOT: process.env.DOTNET_ROOT,
        ASPNETCORE_ENVIRONMENT: 'Development', ASPNETCORE_URLS: 'http://127.0.0.1:0',
        ConnectionStrings__Administration: database, Administration__Authority: authority,
        Administration__SourceUrl: 'https://source.example.org/test' };
      function setting(prefix, value) {
        if (typeof value === 'string') env[prefix] = value;
        else for (const [key, child] of Object.entries(value)) setting(prefix + '__' + key, child);
      }
      setting('Administration__Providers', providers);
      env.ADMINISTRATION_SURFACE = guest ? 'support' : 'operator';
      env.ASPNETCORE_CONTENTROOT = root;
      setting('Support', {
        Enabled: 'true', Public: String(guest), FallbackEmail: 'help@example.org',
        Queues: [{Id: queue, Name: 'Board', ...(guest ? {} : {
          Reviewers: [sub], Specialists: [sub], Custodians: [sub], ServiceKey: machineKey, ItemKinds: ['post']
        })}]
      });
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
      return { stop, call, base };
    }

    const { stop, call, base } = await run([north, south]);
    const site = await run([], true);
    if (process.env.TEST_STATIC) {
      const page = await (await fetch(site.base + '/')).text();
      assert.match(page, /mailto:help@example.org/);
      assert.doesNotMatch(page, /SUPPORT_EMAIL/);
      const bundle = async name => (await readFile(new URL('index.html', browser(name)), 'utf8'))
        .match(/src="(main-[^"]+\.js)"/)[1];
      for (const [origin, own, other] of [[site.base, 'support', 'administrator'], [base, 'administrator', 'support']]) {
        assert.equal((await fetch(origin + '/' + await bundle(own))).status, 200);
        assert.equal((await fetch(origin + '/' + await bundle(other))).status, 404);
      }
    }
    const api = '/api/support/cases';
    const post = (url, body, headers = {}) => fetch(url, { method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const staff = { Authorization: 'Bearer ' + token };
    const key = randomBytes(32).toString('hex');
    const draft = { instance: queue, kind: 'privacy', details: 'Synthetic request', requestId: randomUUID(),
      representative: false, accessKey: key, categories: ['threat'] };
    assert.equal((await post(base + api, draft)).status, 404);
    assert.equal((await fetch(site.base + '/api/cases', { headers: staff })).status, 404);
    const request = await post(site.base + api, draft);
    assert.equal(request.status, 200);
    const ticket = await request.json();
    const personal = site.base + api + '/' + ticket.id;
    const desk = base + '/api/cases/' + ticket.id;
    assert.equal((await fetch(personal)).status, 404);
    assert.equal((await fetch(personal, {headers:staff})).status, 401);
    const note = { requestId: randomUUID(), revision: 1, action: 'note', message: 'Staff-only receipt' };
    assert.equal((await post(desk + '/actions', note, staff)).status, 200);
    assert.equal((await post(desk + '/actions', {...note, requestId: randomUUID(), action: 'reply',
      revision: 2, message: 'Verified reply'}, staff)).status, 200);
    const customer = await fetch(personal, { headers: { 'X-Case-Key': key } });
    assert.match(customer.headers.get('cache-control'), /no-store/);
    const visible = await customer.text();
    assert.doesNotMatch(visible, /Staff-only receipt/);
    assert.match(visible, /Verified reply/);
    const internal = '/internal/support/v1/' + queue + '/decisions?after=0';
    const machine = { headers: { 'X-Instance-Key': machineKey } };
    assert.equal((await fetch(site.base + internal, machine)).status, 404);
    assert.equal((await fetch(base + internal, machine)).status, 200);
    await site.stop();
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
