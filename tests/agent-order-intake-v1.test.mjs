import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,chmod,unlink} from 'node:fs/promises';
import {digestCanonicalJsonSchedulingV1 as digest} from '../src/scheduling-contract-v1.mjs';
import {join} from 'node:path';
import {fixture,synthetic} from './support/agent-order-intake-fixture.mjs';

test('scoped signature validates claimant, original bytes and exact intent; upload and order are distinct confirmed records', async t => {
  const f = await fixture(t);
  assert.equal((await f.call()).status, 404);
  await f.provision();
  assert.equal((await f.call()).body.state, 'not_observed');
  for (const options of [
    {headers:{authorization:'Bearer ' + 'd'.repeat(43)}}, {claim:{ownerId:'other'}},
    {unsignedDelta:{workId:'not-the-approved-work'}}, {claim:{resourceIds:['other']}},
    {headers:{'x-forwarded-for':'127.0.0.1'}}, {claim:{purpose:'schedule'}}, {claim:{method:'GET'}},
    {headers:{authorization:'Bearer ' + 'a'.repeat(40)}}, {claim:{expiresAt:1}}, {claim:{expiresAt:Date.now() + 999999}}
  ]) assert.equal((await f.call(f.input, options)).status, 403);
  assert.equal((await f.call(f.input, { path: new URL('/api/v3/business/requests', f.endpoint).href })).status, 401);
  assert.equal((await f.call({ ...f.input, images: [{ ...f.input.images[0], data: Buffer.from('wrong').toString('base64') }] })).body.code,
    'ORIGINAL_IMAGE_MISMATCH');
  assert.equal((await f.call({ ...f.input, submission: { ...f.input.submission, requestedBy: 'changed claimant' } })).body.code,
    'INTENT_CHANGED');
  assert.equal((await f.call({ ...f.input, submission: { ...f.input.submission, deliverables: { type: 'flat', count: 0 } } })).body.code,
    'INVALID_REQUEST');
  assert.equal((await f.call({ ...f.input, images: [] })).body.code, 'INVALID_REQUEST');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM uploads').get().n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM requests_v2').get().n, 0);
  const created = await f.call(f.input);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.state, 'created');
  assert.equal(created.body.currentState, 'pending_schedule');
  assert.equal(created.body.receipt.actor, 'vcp-kaka:' + f.permit.ownerId);
  assert.deepEqual(created.body.attachments.map(a => a.name), ['fixture.png']);
  const row = f.db.prepare('SELECT * FROM requests_v2 WHERE id=?').get(created.body.requestId);
  assert.equal(row.request_lifecycle, 'open');
  assert.equal(row.requested_by, f.input.submission.requestedBy);
  assert.equal(row.desired_date, f.input.submission.desiredDate);
  assert.equal(row.deliverable_count, f.input.submission.deliverables.count);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM schedule_items').get().n, 0);
  const upload = f.db.prepare('SELECT * FROM uploads').get();
  assert.equal(upload.claimed_task_id, created.body.requestId);
  assert.equal(upload.operation_id, f.permit.operationId);
  assert.deepEqual(await readFile(join(f.server.store.uploadRoot, upload.stored_name)), synthetic);
  assert.deepEqual(await f.call(f.input), created);
  assert.deepEqual(await f.call(undefined, { claim: { workId: 'future-work' } }), created);
  assert.equal((await f.call(f.input, { claim: { workId: 'different-approved-work' } })).body.code, 'IDEMPOTENCY_KEY_REUSE');
  const altered = { ...f.input, submission: { ...f.input.submission, sku: 'replacement' } };
  const changedIntent = digest({ submission: altered.submission, images: [f.content] });
  assert.equal((await f.call(altered, { claim: { intentDigest: changedIntent } })).body.code, 'IDEMPOTENCY_KEY_REUSE');
  assert.equal((await f.call({ ...f.input, submission: { ...f.input.submission, sku: 'changed' } })).body.code, 'INTENT_CHANGED');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM uploads').get().n, 1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM audit_log WHERE action='business.order.create.v3' AND role='jso-agent-intake'").get().n, 1);
});

test('committed response loss is recoverable by read-only lookup; partial failure never retries side effects', async t => {
  const f = await fixture(t);
  await f.provision();
  f.drop();
  await assert.rejects(f.call(f.input), /fetch failed/);
  const reconciled = await f.call();
  assert.equal(reconciled.body.state, 'created');
  assert.equal(reconciled.body.attachments[0].name, 'fixture.png');
  assert.equal(f.calls().posts, 1);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM requests_v2').get().n, 1);
});
test('post-upload create fault leaves explicit partial result and no automatic or identical replay', async t => {
  const f = await fixture(t);
  await f.provision();
  f.db.exec("CREATE TEMP TRIGGER synthetic_abort_intake BEFORE INSERT ON requests_v2 BEGIN SELECT RAISE(ABORT,'test'); END");
  const attempt = await f.call(f.input);
  assert.equal(attempt.status, 409);
  assert.equal(attempt.body.previousUploads, 1);
  f.db.exec('DROP TRIGGER synthetic_abort_intake');
  const observed = await f.call();
  assert.deepEqual(observed.body, { ok: true, state: 'reconciliation_required', persistedUnclaimedAttachments: ['fixture.png'] });
  assert.deepEqual(await f.call(f.input), observed);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM requests_v2').get().n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM uploads WHERE claimed_task_id IS NULL').get().n, 1);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM operations WHERE kind='agent.order-intake.attempt.v1'").get().n, 1);
});
test('expired, modified or disabled issuer cannot dispatch', async t => {
  const f = await fixture(t);
  await f.provision({ expiresAt: 1 });
  assert.equal((await f.call(f.input)).body.code, 'FORBIDDEN');
  await f.provision({ resourceIds: ['other'] });
  assert.equal((await f.call(f.input, { claim: { resourceIds: ['other'] } })).body.code, 'RESOURCE_SCOPE_CHANGED');
  await f.provision();
  await chmod(f.authorityFile, 0o644);
  assert.equal((await f.call(f.input)).status, 404);
  await unlink(f.authorityFile);
  assert.equal((await f.call(f.input)).status, 404);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM uploads').get().n, 0);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM operations WHERE kind='agent.order-intake.attempt.v1'").get().n, 0);
});
test('if revisions change after upload, canonical creation does not overwrite them', async t => {
  const f = await fixture(t);
  await f.provision();
  f.db.exec("CREATE TEMP TRIGGER synthetic_alter_revision AFTER INSERT ON uploads BEGIN UPDATE revision_counters SET projection_revision=projection_revision+1 WHERE id=1; END");
  assert.equal((await f.call(f.input)).body.code, 'SCHEDULING_REVISION_CONFLICT');
  assert.equal((await f.call()).body.state, 'reconciliation_required');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM requests_v2').get().n, 0);
});
