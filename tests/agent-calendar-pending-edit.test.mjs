import test from 'node:test';
import assert from 'node:assert/strict';
import { digestCanonicalJsonSchedulingV1 as digest } from '../src/scheduling-contract-v1.mjs';
import { fixture } from './support/agent-order-intake-fixture.mjs';
import { scheduleOrders, createOrder } from './support/first-launch-v3-fixture.mjs';

const fixtureNow='2026-10-11T17:00:00Z'; // Monday 01:00 Asia/Shanghai
const op='SYNTHETIC-PENDING-EDIT';
const calendar=(f,command,claims={})=>f.call(undefined,{path:f.endpoint+'/preview_calendar?query='+encodeURIComponent(JSON.stringify(command)),
  claim:{purpose:'jso-calendar-preview-v1',operationId:'calendar-preview',intentDigest:digest(command),...claims}});
const inspect=(f,requestId)=>f.call(undefined,{path:f.endpoint+'/'+op+'/edit?query='+encodeURIComponent(JSON.stringify({requestId})),
  claim:{purpose:'jso-order-inspect-v1',operationId:op,intentDigest:digest({requestId})}});
const edit=(f,command,claims={},options={})=>f.call(command,{path:f.endpoint+'/'+command.operationId+'/edit',
  claim:{purpose:'jso-order-edit-v1',operationId:command.operationId,intentDigest:digest(command),...claims},...options});
const receipt=(f,claims={})=>f.call(undefined,{path:f.endpoint+'/'+op+'/edit',claim:{purpose:'jso-order-edit-v1',operationId:op,...claims}});
const windowFor=(f,more={})=>({resourceId:f.resourceId,date:'今天',timeZone:'Asia/Shanghai',windowStart:'09:00',windowEnd:'12:00',
  durationMinutes:30,mode:'find',...more});
const table=(f,name)=>JSON.stringify(f.db.prepare('SELECT * FROM '+name).all());
const slim = ({business_updated_at,core_brief_summary,legacy_deliver_text,deliverable_count,...kept})=>kept;
const localTime = utc=>new Date(Date.parse(utc)+8*60*60000).toISOString().slice(11,16);

test('scoped read preview uses formal configured windows, bookings and buffer with exact versus continuous intent',async t=>{
  const f=await fixture(t,undefined,{calendarNow:fixtureNow});
  await f.provision();
  assert.equal((await calendar(f,windowFor(f))).status,403); // default off
  await f.provision({capabilities:['calendar']});
  const sessions=await scheduleOrders(f,2);
  const before=['operations','requests_v2','schedule_items','revision_counters'].map(x=>table(f,x));
  const exactFrom=localTime(sessions[0].plannedEnd);
  const exactTo=localTime(new Date(Date.parse(sessions[0].plannedEnd)+30*60000).toISOString());
  const blocked=await calendar(f,windowFor(f,{windowStart:exactFrom,windowEnd:exactTo,mode:'exact'}));
  assert.equal(blocked.status,200,JSON.stringify(blocked));
  assert.equal(blocked.body.feasible,false);
  assert.equal(blocked.body.date,'2026-10-12');
  assert.equal(blocked.body.slot,null);
  const open=await calendar(f,windowFor(f));
  assert.equal(open.status,200);
  assert.equal(open.body.feasible,true);
  assert.equal(open.body.slot.bufferMinutes,20);
  assert.ok(Date.parse(open.body.slot.start)>=Date.parse(sessions.at(-1).plannedEnd)+20*60000);
  assert.equal(Date.parse(open.body.slot.end)-Date.parse(open.body.slot.start),30*60000);
  assert.equal(open.body.estimated,true);
  const explicit=await calendar(f,windowFor(f,{date:'2026-10-13',timeZone:'北京时间',windowStart:'14:00',windowEnd:'15:30',mode:'exact',durationMinutes:90}));
  assert.equal(explicit.body.date,'2026-10-13');
  assert.equal(explicit.body.slot.start,'2026-10-13T06:00:00.000Z');
  assert.equal(explicit.body.slot.end,'2026-10-13T07:30:00.000Z');
  assert.equal((await calendar(f,windowFor(f,{date:'明天'}))).body.date,'2026-10-13');
  assert.equal((await calendar(f,windowFor(f,{timeZone:'America/Vancouver'}))).body.code,'UNSUPPORTED_TIME_ZONE');
  assert.equal((await calendar(f,windowFor(f,{date:'下周'}))).body.code,'UNSUPPORTED_DATE');
  assert.equal((await calendar(f,windowFor(f,{mode:'exact'}))).body.code,'WINDOW_DURATION_MISMATCH');
  assert.equal((await calendar(f,windowFor(f,{windowStart:'11:30',windowEnd:'12:30',mode:'exact',durationMinutes:60}))).body.feasible,false);
  assert.equal((await calendar(f,windowFor(f,{resourceId:'OTHER'}))).status,403);
  assert.equal((await calendar(f,windowFor(f),{ownerId:'other'})).status,403);
  assert.equal((await calendar(f,windowFor(f),{intentDigest:'sha256:'+'0'.repeat(64)})).body.code,'INTENT_CHANGED');
  assert.deepEqual(['operations','requests_v2','schedule_items','revision_counters'].map(x=>table(f,x)),before);
});
test('studio configured cap preserves block end and respects start/end intersection',async t=>{
  const f=await fixture(t,undefined,{calendarNow:fixtureNow,capAtBlockEnd:true});
  await f.provision({capabilities:['calendar']});
  const lunch=await calendar(f,windowFor(f,{windowStart:'11:30',windowEnd:'12:00',mode:'exact'}));
  assert.equal(lunch.body.slot.end,'2026-10-12T04:00:00.000Z');
  assert.equal(lunch.body.slot.bufferMinutes,0);
  const narrow=await calendar(f,windowFor(f,{windowStart:'14:00',windowEnd:'14:30',mode:'find'}));
  assert.equal(narrow.body.slot.end,'2026-10-12T06:30:00.000Z');
  assert.equal(narrow.body.slot.bufferMinutes,20);
});
test('one exact edit preserves other facts and attachments; lost receipt read back without mutation',async t=>{
  const f=await fixture(t);
  await f.provision({capabilities:['create','edit']});
  const created=await f.call(f.input);
  assert.equal(created.body.state,'created');
  const requestId=created.body.requestId;
  const before=f.db.prepare('SELECT * FROM requests_v2 WHERE id=?').get(requestId);
  const assets=table(f,'uploads');
  const ready=await inspect(f,requestId);
  assert.equal(ready.status,200);
  const command={operationId:op,requestId,shootingInstructions:'合成验收：只改标注区域',deliverableCount:4,
    expectedScheduleRevision:ready.body.expectedScheduleRevision,expectedProjectionRevision:ready.body.expectedProjectionRevision};
  assert.equal((await edit(f,{...command,priority:'p0'})).body.code,'INVALID_REQUEST');
  assert.equal((await edit(f,{...command,note:'would overwrite'})).body.code,'INVALID_REQUEST');
  assert.equal((await edit(f,command,{ownerId:'different'})).status,403);
  assert.equal((await edit(f,command,{}, {unsignedDelta:{workId:'mismatched'}})).status,403);
  assert.equal((await edit(f,{...command,expectedProjectionRevision:command.expectedProjectionRevision-1})).body.code,'SCHEDULING_REVISION_CONFLICT');
  assert.equal((await receipt(f)).body.state,'not_observed');
  f.drop();
  await assert.rejects(edit(f,command),/fetch failed/);
  const record=await receipt(f);
  assert.equal(record.body.state,'edited');
  assert.deepEqual(record.body.receipt.changes,{shootingInstructions:command.shootingInstructions,deliverableCount:4});
  assert.equal(record.body.receipt.actor,'vcp-kaka:fixture-kaka');
  assert.deepEqual(await edit(f,command),record);
  assert.equal((await edit(f,command,{workId:'other-work'})).body.code,'IDEMPOTENCY_KEY_REUSE');
  assert.equal((await edit(f,{...command,deliverableCount:8})).body.code,'IDEMPOTENCY_KEY_REUSE');
  assert.equal((await receipt(f,{workId:'future-work'})).body.state,'edited');
  const after=f.db.prepare('SELECT * FROM requests_v2 WHERE id=?').get(requestId);
  assert.deepEqual(slim(after),slim(before));
  assert.equal(after.core_brief_summary,command.shootingInstructions);
  assert.equal(after.legacy_deliver_text,command.shootingInstructions);
  assert.equal(after.deliverable_count,4);
  assert.equal(table(f,'uploads'),assets);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM operations WHERE kind='business.order.kaka-edit.v1'").get().n,1);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM schedule_items').get().n,0);
});
test('scheduled, started, closed and extra actions are denied; read policy cannot edit',async t=>{
  const f=await fixture(t,undefined,{calendarNow:fixtureNow});
  const sessions=await scheduleOrders(f,2);
  const first=f.db.prepare('SELECT task_id FROM schedule_item_tasks WHERE schedule_item_id=?').get(sessions[0].id).task_id;
  const second=f.db.prepare('SELECT task_id FROM schedule_item_tasks WHERE schedule_item_id=?').get(sessions[1].id).task_id;
  f.setTime(sessions[0].plannedStart);
  await f.ok('/api/v3/business/run-events',{eventId:'START-EDIT-FIXTURE',runId:'RUN-EDIT-FIXTURE',scheduleItemId:sessions[0].id,eventType:'start',expectedRunRevision:0});
  const closed=(await createOrder(f,2)).result.requestId;
  f.db.prepare("UPDATE requests_v2 SET request_lifecycle='cancelled' WHERE id=?").run(closed);
  const pending=(await createOrder(f,3)).result.requestId;
  const rev=(await f.state()).revisions;
  const command={operationId:op,requestId:pending,deliverableCount:2,expectedScheduleRevision:rev.scheduleRevision,
    expectedProjectionRevision:rev.projectionRevision};
  await f.provision({capabilities:['calendar']});
  assert.equal((await edit(f,command)).status,403);
  await f.provision({capabilities:['edit']});
  for(const id of [first,second,closed]){
    assert.equal((await inspect(f,id)).body.code,'REQUEST_IMMUTABLE');
    assert.equal((await edit(f,{...command,requestId:id})).body.code,'REQUEST_IMMUTABLE');
  }
  assert.equal((await f.call(command,{path:new URL('/api/v3/business/requests/edit',f.endpoint).href})).status,401);
  assert.equal((await edit(f,{...command,desiredDate:'2026-10-13'})).body.code,'INVALID_REQUEST');
  assert.equal((await edit(f,{...command,uploadIds:['UP-REPLACE-123']})).body.code,'INVALID_REQUEST');
  assert.equal((await edit(f,{...command,shootingInstructions:'x'.repeat(101)})).body.code,'INVALID_REQUEST');
  assert.equal((await receipt(f)).body.state,'not_observed');
});
