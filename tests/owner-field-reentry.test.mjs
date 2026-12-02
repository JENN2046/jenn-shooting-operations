import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {dom} from './support/manage-synthetic-dom.mjs';
import {browserStorage} from './support/kiosk-offline-fixture.mjs';
import {deriveKioskActionState,createKioskControlLock} from '../public/kiosk-control-lock.js';
import {encodeOwnerFieldBindingV1} from '../public/kiosk-queue-protocol-v3.js';
const settle=async()=>{await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));};
function lockManager(){const held=new Map();return {held,request:async(name,options,callback)=>{if(held.has(name))return callback(null);const entry={};held.set(name,entry);try{return await callback({name});}finally{if(held.get(name)===entry)held.delete(name);}}};}
function page(locks,{request=async()=>{throw TypeError('synthetic offline');},online=false,queuedItems=[],storage=browserStorage()}={}){
 const {ids,document}=dom(),handlers=new Map();document.getElementById=id=>ids.get(id);document.hidden=false;
 ids.get('complete-dialog').close=()=>{};
 const window={addEventListener(name,fn){const a=handlers.get(name)??[];a.push(fn);handlers.set(name,a);},removeEventListener(){}};
 const browserSession={authenticated:false,request};
 const context=vm.createContext({document,window,navigator:{locks,onLine:online},localStorage:storage,createBrowserQueueStorage:()=>({}),createOwnerFieldTransportV1:()=>({}),createKioskOfflineQueue:()=>({inspect:()=>({ok:true,items:[],pendingCount:0,syncStatus:'idle'})}),browserSession,deriveKioskActionState,createKioskControlLock,encodeOwnerFieldBindingV1,crypto:{randomUUID},Date,Intl,AbortSignal,structuredClone,setInterval:()=>1});
 context.queuedItems=queuedItems;let replays=0;context.recordReplay=()=>{replays++;};
 const source=readFileSync(new URL('../public/kiosk-online-v3.js',import.meta.url),'utf8').replace(/^import .*;\n/gm,'');
 vm.runInContext(source+`\nglobalThis.seed=()=>{identity={subjectId:'Jenn',deviceId:'BROWSER-SYNTHETIC-001',resourceId:'Jenn'};model={sessions:[{id:'SESSION-SYNTHETIC-001',state:'scheduled',supported:true,run:null,tasks:[{name:'synthetic',sku:'synthetic',shootingSubtype:'产品3D主图'}]}],revisions:{scheduleRevision:1},writeAdmission:'enabled',conflict:false};selected=model.sessions[0].id;queue={inspect:()=>({ok:true,items:queuedItems,pendingCount:queuedItems.length,syncStatus:'idle'}),replay:async()=>{recordReplay();return {ok:true,pendingCount:queuedItems.length};}};render();};globalThis.state=()=>({controlling,viewActive,identity,selected});`,context);
 context.seed();return {ids,browserSession,state:context.state,replays:()=>replays,async fire(name,detail){await Promise.all((handlers.get(name)??[]).map(fn=>fn({detail})));await settle();}};
}
test('card entry while Cookie identity is loading preserves the exact pending receipt and never writes',async()=>{
 const locks=lockManager(),storage=browserStorage();let resolveIdentity;
 const identity={ok:true,role:'administrator',protocolVersion:4,subjectId:'Jenn',deviceId:'BROWSER-SYNTHETIC-001',resourceId:'Jenn'};
 const key='jso.field.owner.pending.v1:'+JSON.stringify([identity.subjectId,identity.deviceId,identity.resourceId]);
 const pending=JSON.stringify({...identity,command:{eventId:'PRESERVE-ORIGINAL-RECEIPT'}});storage.setItem(key,pending);
 const p=page(locks,{storage,online:true,request:async(path,opt)=>{
  assert.equal(opt.method,'GET');
  if(path.endsWith('/identity'))return new Promise(resolve=>{resolveIdentity=resolve;});
  assert.ok(path.endsWith('/day'));return dayReply([first,second]);
 }});
 p.browserSession.authenticated=true;
 const restoring=p.fire('jso-session-changed');
 assert.equal(p.state().identity,null);
 await p.fire('jso-field-view',{active:true,scheduleItemId:second.id});
 assert.match(p.ids.get('live-message').textContent,/正在核对/);
 resolveIdentity({ok:true,json:async()=>identity});await restoring;await settle();
 assert.equal(p.state().selected,second.id,p.ids.get('live-message').textContent);assert.equal(p.ids.get('live-message').textContent,'');
 assert.equal(storage.getItem(key),pending);assert.equal(p.ids.get('pending-count').textContent,'1');
 assert.equal(p.replays(),0);await p.fire('pagehide');
});
test('owner field shows one next action and does not present local start as confirmed',async()=>{
 const items=[],p=page(lockManager(),{queuedItems:items});
 await p.fire('jso-field-view',{active:true});
 assert.equal(p.ids.get('action-start').hidden,false);
 assert.equal(p.ids.get('action-complete').hidden,true);
 items.push({scheduleItemId:'SESSION-SYNTHETIC-001',runId:'RUN-SYNTHETIC-001',eventType:'start',expectedRunRevision:0,occurredAt:'2026-10-12T01:00:00Z',recordingMode:'device-declared'});
 await p.fire('offline');
 assert.equal(p.ids.get('action-start').hidden,true);
 assert.equal(p.ids.get('action-complete').hidden,false);
 assert.equal(p.ids.get('confirmed-state').textContent,'服务端：待开始');
 assert.match(p.ids.get('pending-state').textContent,/待服务端确认/);
 assert.equal(p.ids.get('pending-count').textContent,'1');
 assert.equal(p.replays(),0);
 await p.fire('pagehide');
});

test('loaded personal field reacquires existing control after management → offline → field',async()=>{
 const locks=lockManager(),p=page(locks);
 await p.fire('jso-field-view',{active:true});assert.equal(p.state().controlling,true);
 await p.fire('jso-field-view',{active:false});assert.equal(locks.held.size,0);
 await p.fire('jso-field-view',{active:true});assert.equal(p.state().controlling,true);assert.equal(p.ids.get('action-start').disabled,false);assert.equal(locks.held.size,1);
 await p.fire('pagehide');assert.equal(locks.held.size,0);
});
test('offline field reentry never steals another window control; leaving makes it available',async()=>{
 const locks=lockManager(),a=page(locks),b=page(locks);
 await a.fire('jso-field-view',{active:true});await b.fire('jso-field-view',{active:true});assert.equal(a.state().controlling,true);assert.equal(b.state().controlling,false);assert.equal(b.ids.get('action-start').disabled,true);assert.equal(locks.held.size,1);
 await a.fire('jso-field-view',{active:false});assert.equal(locks.held.size,0);
 await b.fire('jso-field-view',{active:false});await b.fire('jso-field-view',{active:true});assert.equal(b.state().controlling,true);
 await b.fire('pagehide');assert.equal(locks.held.size,0);
});
test('logout and leave during delayed refresh cannot leave or reacquire a hidden field lock',async()=>{
 const locks=lockManager(),a=page(locks);await a.fire('jso-field-view',{active:true});
 await a.fire('jso-session-changed');assert.equal(a.state().identity,null);assert.equal(locks.held.size,0);
 await a.fire('jso-field-view',{active:true});assert.equal(locks.held.size,0);
 let fail,entered;const ready=new Promise(r=>entered=r),b=page(locks,{request:()=>{entered();return new Promise((_,r)=>fail=r);}});
 const opening=b.fire('jso-field-view',{active:true});await ready;await b.fire('jso-field-view',{active:false});fail(TypeError('synthetic offline'));await opening;
 assert.equal(b.state().viewActive,false);assert.equal(b.state().controlling,false);assert.equal(locks.held.size,0);
});
function booked(id,name){return {id,state:'scheduled',supported:true,run:null,tasks:[{name,sku:id,shootingSubtype:'产品3D主图'}]};}
function dayReply(sessions){return {ok:true,json:async()=>({ok:true,currentId:sessions[0]?.id,sessions,revisions:{scheduleRevision:2},writeAdmission:'enabled',conflict:false})};}
const first=booked('CURRENT-SESSION','当前场次'),second=booked('NEXT-SESSION','下一场次');

test('authenticated field shortcut follows the exact card even with a different server default; absence never falls back',async()=>{
 const locks=lockManager();let sessions=[first,second],writes=0;
 const p=page(locks,{online:true,queuedItems:[{scheduleItemId:'OLDER',eventType:'start',recordingMode:'device-declared'}],request:async(_,opt)=>{if(opt.method!=='GET')writes++;return dayReply(sessions);}});
 await p.fire('jso-field-view',{active:true,scheduleItemId:second.id});
 assert.equal(p.state().selected,second.id);assert.equal(p.ids.get('current-title').textContent,'下一场次');
 assert.equal(p.ids.get('pending-count').textContent,'1');
 assert.equal(p.replays(),0);assert.equal(writes,0);
 await p.fire('jso-field-view',{active:false});
 sessions=[first];
 await p.fire('jso-field-view',{active:true,scheduleItemId:second.id});
 assert.equal(p.state().selected,null);assert.equal(p.ids.get('action-start').disabled,true);
 assert.match(p.ids.get('live-message').textContent,/已不在本人现场列表/);
 assert.equal(p.ids.get('pending-count').textContent,'1');assert.equal(p.replays(),0);assert.equal(writes,0);
 await p.fire('pagehide');
});

test('delayed first shortcut response cannot overwrite the second selected scene or reacquire after leave',async()=>{
 const locks=lockManager(),waiting=[];
 const p=page(locks,{online:true,request:(_,opt)=>{assert.equal(opt.method,'GET');return new Promise(resolve=>waiting.push(resolve));}});
 const a=p.fire('jso-field-view',{active:true,scheduleItemId:first.id});
 const b=p.fire('jso-field-view',{active:true,scheduleItemId:second.id});
 assert.equal(waiting.length,2);
 waiting[1](dayReply([first,second]));await b;assert.equal(p.state().selected,second.id);
 waiting[0](dayReply([first]));await a;assert.equal(p.state().selected,second.id);
 const hidden=p.fire('jso-field-view',{active:true,scheduleItemId:first.id});
 await p.fire('jso-field-view',{active:false});waiting[2](dayReply([first]));await hidden;
 assert.equal(p.state().viewActive,false);assert.equal(p.state().controlling,false);assert.equal(locks.held.size,0);
});
