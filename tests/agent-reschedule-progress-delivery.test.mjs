import test from 'node:test';
import assert from 'node:assert/strict';
import {fixtureItem3,share,abilities,date} from './support/agent-jso-item3-fixture.mjs';
import {digestCanonicalJsonSchedulingV1 as digest} from '../src/scheduling-contract-v1.mjs';

const op='SYN-RESCHEDULE-SUGGESTION',registerId='JSO-DELIVERY:SYNTHETIC-WHITE-V1';
const stat=(f,requestId,claims={})=>{
  const command={requestId};
  return f.call(undefined,{path:f.endpoint+'/shooting_progress?query='+encodeURIComponent(JSON.stringify(command)),
    claim:{purpose:'jso-shooting-progress-v1',operationId:'shooting-progress',intentDigest:digest(command),...claims}});
};
const suggestion=(f,change={},claims={})=>{
  const command={operationId:op,resourceId:f.resourceId,scheduleItemId:f.reschedule.id,date,timeZone:'北京时间',
    windowStart:'14:00',windowEnd:'14:30',...change};
  return f.call(undefined,{path:f.endpoint+'/'+op+'/preview_reschedule?query='+encodeURIComponent(JSON.stringify(command)),
    claim:{purpose:'jso-reschedule-preview-v1',operationId:op,intentDigest:digest(command),...claims}});
};
const record=(f,change={},claims={},options={})=>{
  const command={operationId:registerId,orderId:f.linkedId,sku:f.sku,color:'白色',version:1,path:share+'/SYNTHETIC/white-v1',...change};
  return f.call(command,{path:f.endpoint+'/'+encodeURIComponent(command.operationId)+'/delivery_registration',
    claim:{purpose:'jso-delivery-registration-v1',operationId:command.operationId,intentDigest:digest(command),...claims},...options});
};
const receipt=(f,changes={})=>f.call(undefined,{path:f.endpoint+'/'+encodeURIComponent(registerId)+'/delivery_registration',
  claim:{purpose:'jso-delivery-registration-v1',operationId:registerId,...changes}});
const rows=(f,table)=>f.db.prepare('SELECT * FROM '+table).all();

test('canonical formal reschedule preview suggests exact time and buffer, writes nothing',async t=>{
  const f=await fixtureItem3(t);
  const lists=['operations','schedule_items','revision_counters','notification_outbox'];
  const before=lists.map(k=>rows(f,k));
  const r=await suggestion(f);
  assert.equal(r.status,200,JSON.stringify(r));
  assert.equal(r.body.proposed,true);
  assert.equal(r.body.applied,false);
  assert.equal(r.body.after.start,date+'T06:00:00.000Z');
  assert.equal(r.body.after.end,date+'T06:30:00.000Z');
  assert.equal(r.body.after.reservedUntil,date+'T06:50:00.000Z');
  assert.equal(r.body.before.start,f.reschedule.plannedStart);
  assert.equal((await suggestion(f,{windowEnd:'15:30'})).body.code,'RESCHEDULE_DURATION_MISMATCH');
  assert.equal((await suggestion(f,{timeZone:'America/Vancouver'})).body.code,'UNSUPPORTED_TIME_ZONE');
  assert.equal((await suggestion(f,{resourceId:'another'})).status,403);
  assert.equal((await suggestion(f,{}, {ownerId:'another'})).status,403);
  assert.equal((await suggestion(f,{windowStart:'12:15',windowEnd:'12:45'})).body.code,'RESCHEDULE_OUTSIDE_WORK_WINDOW');
  const local=iso=>new Date(Date.parse(iso)+8*3600000).toISOString().slice(11,16);
  assert.equal((await suggestion(f,{windowStart:local(f.target.plannedStart),windowEnd:local(f.target.plannedEnd)})).body.code,
    'SCHEDULE_RESOURCE_OVERLAP_OR_UNKNOWN');
  assert.equal((await suggestion(f,{scheduleItemId:'does-not-exist'})).body.code,'SCHEDULE_ITEM_NOT_FOUND');
  assert.deepEqual(lists.map(k=>rows(f,k)),before);
});

test('authoritative shooting completion separate from exact linked color delivery and no external notification',async t=>{
  const f=await fixtureItem3(t);
  assert.equal((await stat(f,f.linkedId)).body.shooting.state,'scheduled');
  assert.equal((await stat(f,f.standaloneId)).body.delivery.state,'not_tracked_for_order');
  assert.equal((await stat(f,'no-order-123')).body.code,'ORDER_NOT_FOUND_OR_FORBIDDEN');
  assert.equal((await record(f)).body.code,'STUDIO_DELIVERY_SHOOTING_NOT_COMPLETED');
  await f.complete();
  const shot=await stat(f,f.linkedId);
  assert.equal(shot.body.shooting.state,'shooting_completed');
  assert.equal(shot.body.delivery.state,'not_recorded');
  assert.equal((await record(f,{orderId:f.standaloneId})).body.code,'STUDIO_DELIVERY_ORDER_LINK_REQUIRED');
  assert.equal((await record(f,{sku:'WRONG-SKU'})).body.code,'STUDIO_DELIVERY_INVALID');
  assert.equal((await record(f,{color:'红色'})).body.code,'STUDIO_DELIVERY_INVALID');
  assert.equal((await record(f,{path:'https://example.invalid/image.jpg'})).body.code,'STUDIO_DELIVERY_INVALID');
  assert.equal((await record(f,{path:share+'/../private'})).body.code,'STUDIO_DELIVERY_INVALID');
  assert.equal((await record(f,{path:'smb://other-company.invalid/photos/SYN'})).body.code,'STUDIO_DELIVERY_INVALID');
  assert.equal((await record(f,{notify:true})).body.code,'INVALID_REQUEST');
  assert.equal((await record(f,{}, {ownerId:'not-kaka'})).status,403);
  assert.equal((await record(f,{}, {}, {unsignedDelta:{workId:'new-work'}})).status,403);
  assert.equal((await record(f,{}, {expiresAt:1})).status,403);
  await f.provision({capabilities:abilities.filter(x=>x!=='record_delivery')});
  assert.equal((await record(f)).status,403);
  await f.provision({capabilities:abilities});
  assert.equal((await receipt(f)).body.state,'not_observed');
  const before=rows(f,'notification_outbox');
  f.drop();
  await assert.rejects(record(f),/fetch failed/);
  const known=await receipt(f);
  assert.equal(known.body.state,'registered',JSON.stringify(known));
  assert.equal(known.body.receipt.orderId,f.linkedId);
  assert.equal(known.body.receipt.color,'白色');
  assert.equal(known.body.receipt.confirmedBy,'Jenn');
  assert.equal(known.body.receipt.version,1);
  assert.equal(known.body.receipt.notification,'not_requested');
  assert.equal(known.body.receipt.shareAccess,'not_verified');
  assert.deepEqual(await record(f),known);
  assert.equal((await record(f,{path:share+'/CHANGED'})).body.code,'IDEMPOTENCY_KEY_REUSE');
  assert.equal((await record(f,{}, {workId:'other-work'})).body.code,'IDEMPOTENCY_KEY_REUSE');
  assert.equal((await record(f,{operationId:'JSO-DELIVERY:SECOND-WRONG-OP'})).body.code,'STUDIO_DELIVERY_VERSION_OUT_OF_SEQUENCE');
  const next=await record(f,{operationId:'JSO-DELIVERY:SYNTHETIC-WHITE-V2',version:2,path:share+'/SYNTHETIC/white-v2'});
  assert.equal(next.body.state,'registered');
  const updated=(await stat(f,f.linkedId)).body;
  assert.equal(updated.shooting.state,'shooting_completed');
  assert.equal(updated.delivery.state,'paths_recorded');
  assert.deepEqual(updated.delivery.items.map(i=>[i.color,i.version,i.notification]),
    [['白色',2,'not_requested'],['白色',1,'not_requested']]);
  const unchanged=await f.applicantView();
  assert.equal(unchanged.delivery,undefined);
  assert.equal((await f.studio.sendNext(()=>assert.fail('no new delivery enqueue'))).state,'empty');
  assert.deepEqual(rows(f,'notification_outbox'),before);
});
