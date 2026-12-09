import test from 'node:test';
import assert from 'node:assert/strict';
import { createHttpApp } from '../src/http-app.mjs';
import { createSchedulingV2Application } from '../src/server.mjs';
import { createTrustedPrincipal } from '../src/authorization-v2.mjs';
import { parseStudioQuestion } from '../public/studio-coordination.js';
import { publicFixture } from './support/public-board-fixture.mjs';

const date='2026-10-12';
test('short questions keep the selected day and collect only missing duration',()=>{
 const first=parseStudioQuestion('明天下午能插一组吗？','2026-10-11');
 assert.deepEqual(first,{date,band:'afternoon',duration:undefined});
 assert.deepEqual(parseStudioQuestion('四十五分钟','2026-10-11',first),{date,band:'afternoon',duration:45});
 assert.equal(parseStudioQuestion('半小时','2026-10-11',first).duration,30);
});

test('read-only Board Agent checks real buffers, scopes shift impact, and changes no schedule or receipt',async()=>{
 const fixture=await publicFixture(); const server=fixture.server.server;
 const store=fixture.server.store, db=store.db;
 let now=Date.parse(date+'T07:30:00+08:00');
 const trusted=createTrustedPrincipal({subjectId:'fixture-Jenn',role:'administrator',resourceIds:['Jenn']}).principal;
 const scheduling=createSchedulingV2Application({store,authenticate:req=>req.headers.authorization==='Bearer fixture-owner'?trusted:null,clock:()=>new Date(now)});
 function mount(enabled) {
   server.removeAllListeners('request');
   server.on('request',createHttpApp({store,scheduling,publicBoardEnabled:true,studioCoordinationEnabled:enabled,studioClock:()=>now}));
 }
 mount(false);
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+server.address().port;
 const query=(d=date,band='any',duration=20)=>fetch(origin+'/api/v3/studio-coordination/availability?'+new URLSearchParams({date:d,band,duration}));
 const impact=(id,minutes,authorized=false,extra={})=>fetch(origin+'/api/v3/studio-coordination/impact',{
   method:'POST',headers:{'content-type':'application/json',...(authorized&&{authorization:'Bearer fixture-owner'})},
   body:JSON.stringify({scheduleItemId:id,minutes,...extra})
 });
 const rows=()=>db.prepare("SELECT id,planned_start,planned_end,buffer_after_minutes FROM schedule_items WHERE resource_id='Jenn' AND schedule_status<>'cancelled' ORDER BY planned_start").all();
 const count=()=>db.prepare('SELECT COUNT(*) AS count FROM schedule_reschedule_operations').get().count;
 try{
   assert.equal((await query()).status,404);
   assert.equal((await (await fetch(origin+'/api/client-profile')).json()).studioCoordination,undefined);
   mount(true);
   assert.equal((await (await fetch(origin+'/api/client-profile')).json()).studioCoordination,true);
   const before=rows(), sideEffects=count();
   assert.ok(before.length>1);
   assert.equal((await impact(before[1].id,-10)).status,401);
   assert.equal((await impact(before[1].id,-10,true,{resourceId:'OTHER'})).status,400);
   const conflict=await impact(before[1].id,-10,true);
   assert.equal(conflict.status,409);
   assert.equal((await conflict.json()).code,'SCHEDULE_RESOURCE_OVERLAP_OR_UNKNOWN');
   assert.equal((await query('2026-02-31')).status,400);
   const last=before.at(-1);
   const priorEnd=Date.parse(last.planned_end);
   const occupiedEnd=priorEnd+last.buffer_after_minutes*60_000;
   assert.ok(last.buffer_after_minutes>0);
   now=priorEnd+3*60_000;
   const result=await (await query()).json();
   assert.equal(result.ok,true,JSON.stringify(result));
   assert.ok(result.options.length);
   assert.ok(result.options.every(item=>Date.parse(item.start)>=occupiedEnd));
   assert.ok(result.options.length<=2);
   assert.deepEqual(Object.keys(result).sort(),['bufferMinutes','estimated','ok','options']);
   assert.doesNotMatch(JSON.stringify(result),/synthetic|customer|request|opaque/i);
   now=Date.parse(date+'T07:30:00+08:00');
   const shift=await impact(last.id,70,true);
   const detail=await shift.json();
   assert.equal(shift.status,200,JSON.stringify(detail));
   assert.equal(detail.estimated,true);
   assert.equal(detail.otherSessionsChanged,0);
   assert.deepEqual(rows(),before);
   assert.equal(count(),sideEffects);
 }finally{
   await new Promise(resolve=>server.close(resolve));
   fixture.close();
 }
});
