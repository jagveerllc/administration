import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bulletin } from './bulletin.mjs';

const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
const hash = data => createHash('sha256').update(data).digest('hex');
const manifest = readFileSync(new URL('./manifest.json', import.meta.url), 'utf8');
const registration = JSON.parse(readFileSync(new URL('./registration.json', import.meta.url)));
const paths = { manifest: 'manifest', 'bulletins.read': 'resources/bulletins',
  'bulletins.pin': 'resources/bulletins/actions/pin' };

async function board(t, instance = 'north') {
  const key = randomBytes(32);
  const { server, digest } = bulletin({ INSTANCE_ID: instance, SIGNING_KEY: key.toString('base64'),
    OPERATOR_SUBJECT: 'editor' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port + '/internal/administration/v1/';
  return (capability, change, overrides = {}, query = '') => {
    const body = JSON.stringify(change);
    const iat = Math.floor(Date.now() / 1000);
    const payload = encode({
      iss: 'administration', azp: 'administration', sub: 'editor', aud: 'administration:' + instance,
      iat, nbf: iat, exp: iat + 45, jti: randomUUID(), instance, capability,
      manifest_sha256: capability === 'manifest' ? undefined : digest,
      body_sha256: body ? hash(body) : undefined, request_id: change?.requestId, ...overrides,
    });
    const signed = encode({ alg: 'HS256', typ: 'JWT' }) + '.' + payload;
    const signature = createHmac('sha256', key).update(signed).digest('base64url');
    return fetch(base + paths[capability] + query, {
      method: body ? 'POST' : 'GET', body,
      headers: { Authorization: 'Bearer ' + signed + '.' + signature, 'Content-Type': 'application/json' },
    });
  };
}

test('discovery uses the reviewed bytes and each instance owns its revision', async t => {
  const north = await board(t);
  const south = await board(t, 'south');
  assert.equal(await (await north('manifest')).text(), manifest);
  assert.equal(hash(manifest), registration.Administration.Providers[0].ManifestSha256);
  assert.equal(await (await south('manifest')).text(), manifest.replace('north', 'south'));
  const empty = await north('bulletins.read', undefined, {}, '?q=closed');
  assert.deepEqual(await empty.json(), { items: [], nextCursor: null });
  const change = { itemId: '42', revision: 'v1', reason: 'Community event', requestId: randomUUID() };
  const replies = await Promise.all([north('bulletins.pin', change), north('bulletins.pin', change)]);
  assert.deepEqual(replies.map(r => r.status), [200, 200]);
  const result = await replies[0].json();
  assert.equal(result.revision, 'v2');
  assert.deepEqual(await replies[1].json(), result);
  assert.equal((await north('bulletins.pin', { ...change, reason: 'Another event' })).status, 409);
  assert.equal((await north('bulletins.pin', { ...change, requestId: randomUUID() })).status, 409);
  const first = async request => (await (await request('bulletins.read')).json()).items[0];
  assert.deepEqual((await first(north)).actions, []);
  assert.deepEqual((await first(south)).actions, ['pin']);
});

test('invalid credentials, changed contracts and unsigned intent are denied', async t => {
  const request = await board(t);
  const iat = Math.floor(Date.now() / 1000) - 60;
  for (const claims of [{ iat, nbf: iat, exp: iat + 45 }, { aud: 'administration:south' },
    { azp: 'customer' }, { instance: 'south' }, { iss: 'other' }])
    assert.equal((await request('manifest', undefined, claims)).status, 401);
  for (const claims of [{ manifest_sha256: null }, { manifest_sha256: 'different' },
    { sub: 'customer' }, { capability: 'manifest' }])
    assert.equal((await request('bulletins.read', undefined, claims)).status, 403);
  const change = { itemId: '42', revision: 'v1', reason: 'Test', requestId: randomUUID() };
  for (const claims of [{ body_sha256: 'wrong' }, { request_id: randomUUID() }, { manifest_sha256: null }])
    assert.equal((await request('bulletins.pin', change, claims)).status, 403);
  assert.equal((await request('bulletins.pin', { ...change, reason: ' ' })).status, 400);
  assert.equal((await request('bulletins.pin', change)).status, 200);
});
