// Local protocol demonstration only. All state, including the receipt, dies with this process.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const template = readFileSync(new URL('./manifest.json', import.meta.url), 'utf8');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)
  && value !== '00000000-0000-0000-0000-000000000000';
const root = '/internal/administration/v1/';
const routes = new Map([
  ['GET ' + root + 'manifest', 'manifest'],
  ['GET ' + root + 'resources/bulletins', 'bulletins.read'],
  ['POST ' + root + 'resources/bulletins/actions/pin', 'bulletins.pin'],
]);

function verify(headers, key, instance) {
  const raw = headers.authorization ?? '';
  if ('origin' in headers || 'sec-fetch-site' in headers || raw.length > 8192) return;
  const parts = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(raw);
  if (!parts) return;
  const [, header, payload, signature] = parts;
  const expected = createHmac('sha256', key).update(header + '.' + payload).digest('base64url');
  if (expected.length !== signature.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return;
  const decode = part => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  try {
    const c = decode(payload);
    const now = Math.floor(Date.now() / 1000);
    if (decode(header).alg === 'HS256' && c.iss === 'administration' && c.azp === 'administration'
        && c.aud === 'administration:' + instance && c.instance === instance && uuid(c.jti)
        && Number.isSafeInteger(c.iat) && c.nbf === c.iat && c.exp === c.iat + 45
        && c.nbf <= now && c.exp > now) return c;
  } catch { /* Invalid credentials */ }
}

export function bulletin({ INSTANCE_ID: id, SIGNING_KEY: encoded, OPERATOR_SUBJECT: subject }) {
  const key = Buffer.from(encoded ?? '', 'base64');
  if (key.length < 32 || key.length > 64 || key.toString('base64') !== encoded)
    throw new Error('Set SIGNING_KEY to 32–64 random bytes in Base64.');
  if (!id || !/^[a-z][a-z0-9-]{0,62}$/.test(id) || !subject?.trim())
    throw new Error('Set INSTANCE_ID and OPERATOR_SUBJECT.');

  const manifest = template.replace('"instanceId":"north"', '"instanceId":"' + id + '"');
  const digest = hash(manifest);
  const heading = 'Community meeting • ' + id;
  let receipt, appliedHash;
  const server = createServer(async (req, res) => {
    const reply = (status, body = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    const [path, query] = req.url.split('?');
    const capability = routes.get(req.method + ' ' + path);
    if (!capability) return reply(404);
    const c = verify(req.headers, key, id);
    if (!c) return reply(401);
    if (c.sub !== subject || c.capability !== capability) return reply(403);
    if (capability === 'manifest') return reply(200, manifest);
    if (c.manifest_sha256 !== digest) return reply(403);
    if (capability === 'bulletins.read') {
      const params = new URLSearchParams(query);
      const q = params.get('q') ?? '';
      if (q.length > 100 || params.has('cursor')) return reply(400);
      const item = {
        id: '42', revision: receipt?.revision ?? 'v1', actions: receipt ? [] : ['pin'],
        values: { heading: receipt ? 'Pinned • ' + heading : heading },
      };
      const matches = item.values.heading.toLowerCase().includes(q.toLowerCase());
      return reply(200, { items: matches ? [item] : [], nextCursor: null });
    }

    if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(400);
    let change;
    try {
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 8192) return reply(400);
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      if (hash(bytes) !== c.body_sha256) return reply(403);
      change = JSON.parse(bytes.toString('utf8'));
    } catch { return reply(400); }
    if (!uuid(c.request_id) || change?.requestId !== c.request_id) return reply(403);
    if (Object.keys(change).length !== 4 || typeof change.reason !== 'string'
        || !change.reason.trim() || change.reason.length > 500) return reply(400);

    // A real service must do the receipt lookup, revision check and mutation in one database transaction.
    if (receipt?.requestId === change.requestId)
      return appliedHash === c.body_sha256 ? reply(200, receipt) : reply(409);
    if (change.itemId !== '42') return reply(404);
    if (receipt || change.revision !== 'v1') return reply(409);
    appliedHash = c.body_sha256;
    receipt = { requestId: change.requestId, status: 'applied', message: 'Bulletin pinned.', revision: 'v2' };
    reply(200, receipt);
  });
  return { server, digest };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server, digest } = bulletin(process.env);
  server.listen(Number(process.env.PORT ?? 5401), '127.0.0.1', () => {
    console.log(JSON.stringify({ Id: process.env.INSTANCE_ID, Origin: 'http://127.0.0.1:' + server.address().port,
      ManifestSha256: digest }));
  });
}
