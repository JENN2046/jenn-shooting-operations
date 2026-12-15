import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, submission } from './first-launch-v3-fixture.mjs';
import { createHttpApp } from '../../src/http-app.mjs';
import { createSchedulingV2Application } from '../../src/server.mjs';
import { digestCanonicalJsonSchedulingV1 as digest } from '../../src/scheduling-contract-v1.mjs';
import { intakeRoute } from '../../src/agent-order-intake-v1.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const synthetic = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGUlEQVQokWNgWOVCGmIY1eAyGkqrhmnSAABEZO4BnxR3LQAAAABJRU5ErkJggg==', 'base64');
export async function fixture(t, launchOrder = launch, options={}) {
  const f = await launchOrder();
  t.after(() => f.close());
  const dir = await mkdtemp(join(tmpdir(), 'jso-agent-order-fixture-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const authorityFile = join(dir, 'private-authority.json');
  const db = f.server.store.db;
  const scheduling = createSchedulingV2Application({ store: f.server.store, authenticate: () => null, clock:()=>new Date(options.calendarNow??Date.now()) });
  const studio=await options.studio?.(f);
  const app = createHttpApp({ ...(studio&&{studioShootingRuntime:studio}), store: f.server.store, scheduling, jsoOrderIntakeAuthorityFile: authorityFile,studioCapBufferAtBlockEnd:options.capAtBlockEnd });
  let dropped = false, posts = 0, gets = 0;
  const listen = createServer((req, res) => {
    if (req.url.startsWith(intakeRoute + '/')) req.method === 'POST' ? posts++ : gets++;
    if (dropped && req.method === 'POST') {
      dropped = false;
      const end = res.end.bind(res);
      res.end = (...args) => {
        if (res.statusCode === 200) req.socket.destroy();
        else end(...args);
      };
    }
    app(req, res);
  }).listen(0, '127.0.0.1');
  await once(listen, 'listening');
  t.after(() => new Promise(resolve => { listen.close(resolve); listen.closeAllConnections(); }));
  const endpoint = 'http://127.0.0.1:' + listen.address().port + intakeRoute;
  const content = { sourceId: 'attachment_' + hash(synthetic), name: 'fixture.png', type: 'image/png', sha256: hash(synthetic) };
  const input = { submission: { ...submission(0), reflectivity: 'low' },
    images: [{ ...content, data: synthetic.toString('base64') }] };
  const pair = generateKeyPairSync('ed25519');
  const privateKeyPkcs8 = pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url');
  const publicKeySpki = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const permit = { operationId: input.submission.operationId, ownerId: 'fixture-kaka', workId: 'fixture-work',
    intentDigest: digest({ submission: input.submission, images: [content] }), resourceIds: [f.resourceId] };
  const authority = { ownerId: permit.ownerId, publicKeySpki, resourceIds: [f.resourceId], expiresAt: Date.now() + 180000 };
  const provision = changes => writeFile(authorityFile, JSON.stringify({ ...authority, ...changes }), { mode: 0o600 });
  const call = async (payload, { path = endpoint + '/' + permit.operationId, headers = {}, claim = {}, unsignedDelta } = {}) => {
    const method = payload === undefined ? 'GET' : 'POST';
    const packet = Buffer.from(JSON.stringify({ purpose: 'jso-pending-order-v1', ...permit,
      intentDigest: method === 'POST' ? permit.intentDigest : null, method, expiresAt: Date.now() + 45000, ...claim }));
    const encoded = unsignedDelta ? Buffer.from(JSON.stringify({ ...JSON.parse(packet), ...unsignedDelta })) : packet;
    const proof = encoded.toString('base64url') + '.' + sign(null, packet, pair.privateKey).toString('base64url');
    const response = await fetch(path, {
      method, headers: { authorization: 'Bearer ' + proof, 'content-type': 'application/json', ...headers },
      ...(payload !== undefined && { body: JSON.stringify(payload) })
    });
    return { status: response.status, body: await response.json() };
  };
  return { ...f, studio, db, dir, authorityFile, privateKeyPkcs8, publicKeySpki, endpoint, input, content, permit, provision, call,
    drop: () => { dropped = true; }, calls: () => ({ posts, gets }), image: synthetic };
}
