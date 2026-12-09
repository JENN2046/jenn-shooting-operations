import test from 'node:test';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {readFileSync, rmSync, existsSync, mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {coreFixture} from './support/greenfield-core-fixture.mjs';

const agents=JSON.stringify([{token:'synthetic-agent'.padEnd(40,'x'),subjectId:'test-agent',mode:'executor',resourceIds:['JSO-BIZ-RESOURCE-001']}]);
async function fixture(version=5) {
 const prior=process.env.JSO_AGENT_IDENTITIES_JSON;
 process.env.JSO_AGENT_IDENTITIES_JSON=agents;
 const f=await coreFixture({schemaVersion:12});
 const runtime=await import(pathToFileURL(join(f.app,'src/server-conversation.mjs')));
 const auth=await import(pathToFileURL(join(f.app,'src/business-runtime-auth-v1.mjs')));
 if(version===5){f.record.version=5;f.record.purpose='CORE_SCHEMA12_NATIVE_VCP_CONVERSATION_ACCEPTANCE';f.record.policy.integrations='native-vcp-conversation-v1';f.record.policy.runtimeConfigSha256=f.m.runtimeConfigDigest(process.env,5);f.install();}
 return {...f,runtime,auth,factory:()=>runtime.conversationFactoryFromEnv(process.env),close(){f.close();if(prior===undefined)delete process.env.JSO_AGENT_IDENTITIES_JSON;else process.env.JSO_AGENT_IDENTITIES_JSON=prior;}};
}
test('R4 retains its digest and core-only behavior; conversation cannot mount',async()=>{
 const f=await fixture(4);try{
 const pin=f.m.runtimeConfigDigest();process.env.JSO_AGENT_IDENTITIES_JSON=agents+' ';
 assert.equal(f.m.runtimeConfigDigest(),pin);process.env.JSO_AGENT_IDENTITIES_JSON=agents;
 f.activate();const core=f.server('enabled');core.store.close();
 assert.throws(()=>f.server('enabled',{conversationBoundaryFactory:f.factory()}),/CONVERSATION_DISABLED/);
 f.record.policy.integrations='native-vcp-conversation-v1';f.install();assert.throws(()=>f.m.loadCoreAcceptance(f.filename),/RECORD_INVALID/);
 }finally{f.close();}
});
test('R5 PREPARED stays byte-identical and cannot mount the boundary or enable writes',async()=>{
 const f=await fixture();try{
 const before=readFileSync(f.filename);const app=f.server();assert.equal(app.store.readOnly,true);
 assert.equal(app.writeAdmissionControl.enable().ok,false);app.store.close();
 assert.throws(()=>f.server('disabled',{conversationBoundaryFactory:f.factory()}),/CONVERSATION_DISABLED/);
 assert.deepEqual(readFileSync(f.filename),before);
 }finally{f.close();}
});
test('R5 ACTIVE requires the real matching factory and authenticated identity configuration',async()=>{
 const f=await fixture();try{
 f.activate();const before=readFileSync(f.filename);
 for(const factory of [undefined,()=>({handler(){}}),Object.assign(()=>null,{integration:'native-vcp-conversation-v1'})])assert.throws(()=>f.server('enabled',{conversationBoundaryFactory:factory}),/CONVERSATION_CONFIG/);
 const stale=f.runtime.conversationFactoryFromEnv({...process.env,JSO_AGENT_IDENTITIES_JSON:agents.replace('test-agent','another-agent')});
 assert.throws(()=>f.server('enabled',{conversationBoundaryFactory:stale}),/CONVERSATION_CONFIG/);
 assert.throws(()=>f.server('enabled',{conversationBoundaryFactory:f.factory(),schedulingAuthenticate:()=>null}),/CONVERSATION_CONFIG/);
 const other=f.auth.createBusinessRuntimeOptionsFromEnv({...process.env,JSO_BUSINESS_IDENTITIES_JSON:process.env.JSO_BUSINESS_IDENTITIES_JSON.replace('test-admin','other-admin')});
 assert.throws(()=>f.server('enabled',{conversationBoundaryFactory:f.factory(),...other}),/CONVERSATION_CONFIG/);
 assert.deepEqual(readFileSync(f.filename),before);
 }finally{f.close();}
});
test('R5 agent credential, resource, subject, mode and owner drift fail before store opening',async()=>{
 const f=await fixture();try{
 f.activate();const before=readFileSync(f.filename);
 for(const [key,replacement] of [['token','another-token'.padEnd(40,'x')],['subjectId','other'],['resourceIds',['OTHER']],['mode','observer']]){
 const parsed=JSON.parse(agents);parsed[0][key]=replacement;process.env.JSO_AGENT_IDENTITIES_JSON=JSON.stringify(parsed);
 assert.throws(()=>f.server('enabled',{conversationBoundaryFactory:f.factory()}),key==='mode'?/Invalid agent identity/:/CONFIG_CHANGED/);
 }
 delete process.env.JSO_AGENT_IDENTITIES_JSON;
 assert.throws(()=>f.m.loadCoreAcceptance(f.filename),/CONFIG_CHANGED/);
 process.env.JSO_AGENT_IDENTITIES_JSON=agents;
 const owner=process.env.JSO_BUSINESS_IDENTITIES_JSON;process.env.JSO_BUSINESS_IDENTITIES_JSON=owner.replace('test-admin','other');
 assert.throws(()=>f.m.loadCoreAcceptance(f.filename),/CONFIG_CHANGED/);process.env.JSO_BUSINESS_IDENTITIES_JSON=owner;
 assert.deepEqual(readFileSync(f.filename),before);
 }finally{f.close();}
});
test('R5 missing/revoked materials and unknown integration do not authorize a boundary',async()=>{
 const f=await fixture();try{
 f.activate();f.record.policy.integrations='all';f.install();assert.throws(()=>f.server('enabled',{conversationBoundaryFactory:f.factory()}),/RECORD_INVALID/);
 f.record.policy.integrations='native-vcp-conversation-v1';f.activate();
 rmSync(join(f.custody,'owner-approval.json'));assert.throws(()=>f.server('enabled',{conversationBoundaryFactory:f.factory()}));
 f.install();rmSync(join(f.custody,'acceptance.json'));assert.throws(()=>f.server('enabled',{conversationBoundaryFactory:f.factory()}));
 }finally{f.close();}
});

test('R5 freshly pinned invalid agent identities fail before any store opens',async()=>{
 const f=await fixture();try{
 const valid=JSON.parse(agents)[0];
 const invalid=[
  [{...valid,token:'short'}], [{...valid,token:42}], [{...valid,mode:'observer'}],
  [{...valid,resourceIds:[]}], [{...valid,resourceIds:['']}],
  [{...valid,resourceIds:[valid.resourceIds[0],valid.resourceIds[0]]}],
  [{...valid,subjectId:''}], [valid,{...valid,subjectId:'other'}], [null],
 ];
 const before=readFileSync(f.filename);
 for(const identities of invalid){
  process.env.JSO_AGENT_IDENTITIES_JSON=JSON.stringify(identities);
  f.record.policy.runtimeConfigSha256=f.m.runtimeConfigDigest(process.env,5);f.activate();
  assert.equal(f.m.loadCoreAcceptance(f.filename).prepared,false,'the invalid configuration is genuinely pinned');
  assert.throws(()=>f.server('enabled',{conversationBoundaryFactory:f.factory()}),/Invalid agent/);
  assert.deepEqual(readFileSync(f.filename),before);
  for(const suffix of ['-wal','-shm','-journal'])assert.equal(existsSync(f.filename+suffix),false,suffix);
 }
 }finally{f.close();}
});
test('R5 certified boundary serves owner identity with unchanged grants and restarts in separate processes',async()=>{
 const f=await fixture();try{
 f.activate();
 const code=`import {createOperationsServer,createKioskRuntimeOptionsFromEnv} from ${JSON.stringify(pathToFileURL(join(f.app,'src/server.mjs')).href)};
 import {conversationFactoryFromEnv} from ${JSON.stringify(pathToFileURL(join(f.app,'src/server-conversation.mjs')).href)};
 import {createBusinessRuntimeOptionsFromEnv} from ${JSON.stringify(pathToFileURL(join(f.app,'src/business-runtime-auth-v1.mjs')).href)};
 import assert from 'node:assert/strict';
 const app=createOperationsServer({databasePath:${JSON.stringify(f.filename)},uploadRoot:${JSON.stringify(f.uploads)},orphanCleanupMode:'disabled',cleanupIntervalMs:0,...createKioskRuntimeOptionsFromEnv(process.env),...createBusinessRuntimeOptionsFromEnv(process.env),conversationBoundaryFactory:conversationFactoryFromEnv(process.env)});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.server.address().port;
 assert.equal((await fetch(base+'/healthz')).status,200);
 assert.equal((await fetch(base+'/api/v2/agent/owner-session')).status,403);
 const result=await(await fetch(base+'/api/v2/agent/owner-session',{headers:{authorization:'Bearer '+'a'.repeat(40)}})).json();
 assert.deepEqual(result,{ok:true,subjectId:'test-admin',role:'administrator',resourceIds:['JSO-BIZ-RESOURCE-001']});
 await new Promise(r=>app.server.close(r));console.log('R5_SAME_TARGET_BOUNDARY_OK');`;
 for(let i=0;i<2;i++){const child=spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8',timeout:30000});assert.equal(child.status,0,child.stderr);assert.match(child.stdout,/R5_SAME_TARGET_BOUNDARY_OK/);}
 }finally{f.close();}
});

test('Kaka opt-in is accepted only when pinned; prepared startup is still read-only',async()=>{
 const f=await fixture();
 const state=mkdtempSync(join(tmpdir(),'formal-kaka-state-'));
 const keys={JSO_KAKA_BOARD_RUNTIME:'enabled',JSO_KAKA_BOARD_ORIGIN:'https://jso.synthetic.invalid',
   JSO_KAKA_CORE_STORAGE_ID:'fake-core-for-startup',JSO_ORDER_CHAT_CORE_ORIGIN:'http://127.0.0.1:8881',JSO_ORDER_CHAT_KEY:'A'.repeat(43),JSO_ORDER_CHAT_AUTH_KEY:'B'.repeat(43),JSO_KAKA_STATE_DB:join(state,'access.sqlite')};
 const prior=Object.fromEntries(Object.keys(keys).map(k=>[k,process.env[k]]));
 try{
   Object.assign(process.env,keys);
   assert.throws(()=>f.server(),/CONFIG_CHANGED/);
   f.record.policy.runtimeConfigSha256=f.m.runtimeConfigDigest(process.env,5);
   f.install();
   const prepared=f.server();
   assert.equal(prepared.store.readOnly,true);
   assert.equal(existsSync(keys.JSO_KAKA_STATE_DB),false);
   prepared.store.close();
   f.activate();
   const active=f.server('enabled',{conversationBoundaryFactory:f.factory()});
   await new Promise(r=>active.server.listen(0,'127.0.0.1',r));
   try{
     const origin='http://127.0.0.1:'+active.server.address().port;
     assert.equal((await fetch(origin+'/healthz')).status,200);
     assert.equal((await fetch(origin+'/kaka-board')).status,200);
     assert.equal((await fetch(origin+'/api/v3/kaka/facts')).status,401);
     assert.equal(existsSync(keys.JSO_KAKA_STATE_DB),true);
   }finally{await active.shutdown();}
   process.env.JSO_KAKA_CORE_STORAGE_ID='wrong-core';
   assert.throws(()=>f.server('enabled',{conversationBoundaryFactory:f.factory()}),/CONFIG_CHANGED/);
 }finally{
   for(const [k,v] of Object.entries(prior))if(v===undefined)delete process.env[k];else process.env[k]=v;
   f.close();rmSync(state,{recursive:true,force:true});
 }
});
