import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './support/agent-order-intake-fixture.mjs';
import { createOrder } from './support/first-launch-v3-fixture.mjs';
import { digestCanonicalJsonSchedulingV1 as digest } from '../src/scheduling-contract-v1.mjs';

const now='2026-10-11T17:00:00Z';
const draft=(f, requestId, changes={})=>({requestId,resourceId:f.resourceId,date:'2026-10-12',
  timeZone:'Asia/Shanghai',windowStart:'14:00',windowEnd:'14:30',...changes});
const preview=(f,command,claim={})=>f.call(undefined,{
  path:f.endpoint+'/preview_exact_schedule?query='+encodeURIComponent(JSON.stringify(command)),
  claim:{purpose:'jso-exact-schedule-preview-v1',operationId:'exact-slot-preview',intentDigest:digest(command),...claim}
});
const schedule=(f,command,claim={})=>f.call(command,{
  path:f.endpoint+'/'+encodeURIComponent(command.operationId)+'/exact_schedule',
  claim:{purpose:'jso-exact-schedule-v1',operationId:command.operationId,intentDigest:digest(command),...claim}
});
const receipt=(f,operationId,claim={})=>f.call(undefined,{
  path:f.endpoint+'/'+encodeURIComponent(operationId)+'/exact_schedule',claim:{purpose:'jso-exact-schedule-v1',operationId,...claim}
});
const fromPreview=({plannedStart,plannedEnd,...command})=>command;
async function order(f,index){
  const {result}=await createOrder(f,index);
  const r=(await f.state()).revisions;
  await f.ok(`/api/v3/business/requests/${result.requestId}/duration`,{operationId:'EXACT-DURATION-'+index,requestId:result.requestId,
    expectedScheduleRevision:r.scheduleRevision,expectedProjectionRevision:r.projectionRevision,durationMinutes:30});
  return result.requestId;
}
const tables=['requests_v2','schedule_items','schedule_item_tasks','operations','revision_counters','scheduling_proposals',
  'scheduling_proposal_decisions','notification_outbox','uploads'];
const facts=f=>tables.map(table=>f.db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all());

test('exact schedule uses one signed approval-intent, canonical acceptance and original read-only lost response receipt',async t=>{
  const f=await fixture(t,undefined,{calendarNow:now});
  const requestId=await order(f,0);
  await order(f,1); // A different pending work order must never occupy this slot.
  await f.provision({capabilities:['calendar']});
  const initial=facts(f);
  const prepared=await preview(f,draft(f,requestId));
  assert.equal(prepared.status,200,JSON.stringify(prepared.body));
  assert.equal(prepared.body.state,'exact_preview');
  assert.equal(prepared.body.requiresOwnerConfirmation,true);
  assert.deepEqual(facts(f),initial);
  const p=prepared.body.preview,command=fromPreview(p);
  assert.equal(p.plannedStart,'2026-10-12T06:00:00.000Z');
  assert.equal(p.plannedEnd,'2026-10-12T06:30:00.000Z');
  assert.equal(p.bufferAfterMinutes,20);
  assert.equal((await schedule(f,command)).status,403);
  assert.equal((await receipt(f,p.operationId)).status,403);
  await f.provision({capabilities:['calendar','schedule_exact']});
  assert.equal((await receipt(f,p.operationId)).body.state,'not_observed');
  assert.equal((await schedule(f,command,{ownerId:'some-other-owner'})).status,403);
  assert.equal((await schedule(f,command,{workId:'other-original-work'})).body.code,'SCHEDULING_PREVIEW_CHANGED');
  for(const changes of [{date:'2026-10-13'},{windowStart:'14:01',windowEnd:'14:31'},{resourceId:'wrong-studio'},
    {requestId:'another-order'},{expectedProjectionRevision:p.expectedProjectionRevision+1},{bufferAfterMinutes:0}]){
    const result=await schedule(f,{...command,...changes});
    assert.ok([403,422].includes(result.status),JSON.stringify(result));
  }
  assert.equal((await schedule(f,{...command,windowStart:'14:01'}, {intentDigest:digest(command)})).body.code,'INTENT_CHANGED');
  assert.deepEqual(facts(f),initial);
  f.drop();
  await assert.rejects(schedule(f,command),/fetch failed/);
  const confirmed=await receipt(f,p.operationId,{intentDigest:digest(command)});
  assert.equal(confirmed.status,200,JSON.stringify(confirmed.body));
  const r=confirmed.body.receipt;
  assert.equal(r.requestId,requestId);
  assert.equal(r.plannedStart,p.plannedStart);
  assert.equal(r.plannedEnd,p.plannedEnd);
  assert.equal(r.bufferAfterMinutes,20);
  assert.equal(r.currentScheduleState,'confirmed');
  assert.equal(r.scheduleRevision,p.expectedScheduleRevision+1);
  assert.equal(f.db.prepare('SELECT count(*) n FROM schedule_items').get().n,1);
  assert.equal(f.db.prepare('SELECT count(*) n FROM notification_outbox').get().n,0);
  const after=facts(f);
  assert.deepEqual(await receipt(f,p.operationId,{workId:'later-owner-work'}),confirmed);
  assert.equal((await receipt(f,p.operationId,{intentDigest:digest(command),workId:'different-work'})).body.code,'RECEIPT_SCOPE_MISMATCH');
  assert.deepEqual(await schedule(f,command),confirmed); // Replay only reads the canonical receipt.
  assert.equal((await schedule(f,{...command,bufferAfterMinutes:0})).body.code,'RECEIPT_SCOPE_MISMATCH');
  assert.deepEqual(facts(f),after);
});

test('independent slot transaction including buffer makes previously approved candidate stale with no substitute or second write',async t=>{
  const f=await fixture(t,undefined,{calendarNow:now});
  const wanted=await order(f,0), competing=await order(f,1);
  await f.provision({capabilities:['calendar','schedule_exact']});
  const was=await preview(f,draft(f,wanted));
  assert.equal(was.status,200,JSON.stringify(was.body));
  const later=await preview(f,draft(f,competing,{windowStart:'14:40',windowEnd:'15:10'}),{workId:'other-work'});
  assert.equal(later.status,200,JSON.stringify(later.body));
  const committed=await schedule(f,fromPreview(later.body.preview),{workId:'other-work'});
  assert.equal(committed.status,200,JSON.stringify(committed.body));
  const original=fromPreview(was.body.preview);
  const after=facts(f);
  const blocked=await schedule(f,original);
  assert.ok(['EXACT_SCHEDULE_UNAVAILABLE','SCHEDULING_PREVIEW_CHANGED'].includes(blocked.body.code),JSON.stringify(blocked));
  assert.equal((await receipt(f,original.operationId)).body.state,'not_observed');
  assert.equal(f.db.prepare('SELECT count(*) n FROM schedule_items').get().n,1);
  assert.equal(f.db.prepare('SELECT task_id FROM schedule_item_tasks').get().task_id,competing);
  assert.deepEqual(facts(f),after);
});

test('exact scheduling never guesses a time, timezone, duration or unapproved resource',async t=>{
  const f=await fixture(t,undefined,{calendarNow:now});
  const requestId=await order(f,0);
  await f.provision({capabilities:['calendar','schedule_exact']});
  const before=facts(f);
  for(const [changes,code] of [
    [{timeZone:'America/Vancouver'},'UNSUPPORTED_TIME_ZONE'],[{date:'今天'},'INVALID_EXACT_SCHEDULE_SLOT'],
    [{windowEnd:'14:25'},'EXACT_SCHEDULE_UNAVAILABLE'],[{windowStart:'11:45',windowEnd:'12:15'},'EXACT_SCHEDULE_UNAVAILABLE'],
    [{windowStart:'11:30',windowEnd:'12:00'},'EXACT_SCHEDULE_UNAVAILABLE'], // Existing formal kernel requires buffer to fit its block.
    [{resourceId:'OTHER'},'FORBIDDEN'],[{windowStart:'00:00',windowEnd:'00:30'},'INVALID_EXACT_SCHEDULE_SLOT']
  ])assert.equal((await preview(f,draft(f,requestId,changes))).body.code,code);
  assert.deepEqual(facts(f),before);
});

test('projection changes at canonical commit seam and closed execution windows both atomically refuse writes',async t=>{
  const f=await fixture(t,undefined,{calendarNow:now});
  const target=await order(f,0), db=f.db;
  const [{createAgentExactScheduleV1},{createSqliteSchedulingProposalStoreV1},{assembleSchedulingInputFromSqliteV1},{createTrustedPrincipal}]=
    await Promise.all([import('../src/agent-exact-schedule-v1.mjs'),import('../src/sqlite-scheduling-proposal-store-v1.mjs'),
      import('../src/sqlite-scheduling-input-assembler-v1.mjs'),import('../src/authorization-v2.mjs')]);
  const clock=()=>new Date(now);
  const real=createSqliteSchedulingProposalStoreV1({db,assembleInput:assembleSchedulingInputFromSqliteV1,now:clock,
    authorizeAcceptance:()=>true,refreshProjections(){/* kernel row/revisions rollback still applies */}});
  const principal=createTrustedPrincipal({subjectId:'fixture-kaka',role:'scheduler',resourceIds:[f.resourceId]}).principal;
  const spec=draft(f,target);
  const make=proposalStore=>createAgentExactScheduleV1({db,proposalStore,writeAdmissionControl:f.server.store.writeAdmissionControl,clock});
  const workId='fixture-work',note='fixture-verified-binding';
  const gate=make(real);
  const ready=gate.prepare({principal,command:spec,workId});
  assert.equal(ready.ok,true);
  const command=fromPreview(ready.preview),before=facts(f);
  assert.equal(gate.commit({principal,command,workId,note,executionGuard:()=>false}).code,'AGENT_EXECUTION_WINDOW_CLOSED');
  assert.deepEqual(facts(f),before);
  const delayed=make({...real,adoptPreview(input,actor,opts){
    assert.equal(db.isTransaction,false); // Commit preview is complete, lock not acquired yet.
    db.prepare('UPDATE revision_counters SET projection_revision=projection_revision+1 WHERE id=1').run();
    return real.adoptPreview(input,actor,opts);
  }});
  assert.equal(delayed.commit({principal,command,workId,note,executionGuard:()=>true}).code,'SCHEDULING_PREVIEW_CHANGED');
  assert.equal(db.prepare('SELECT count(*) n FROM schedule_items').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM scheduling_proposals').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM scheduling_proposal_decisions').get().n,0);
});
