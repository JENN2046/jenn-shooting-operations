import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {seedClosedStudio,matter,other} from './support/studio-closed-fixture.mjs';

test('default server entry mounts only explicit loopback authority for one pre-existing matter', {timeout:15000}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'jso-closed-authority-'));
  let child;
  t.after(async()=>{if(child&&child.exitCode===null){const done=once(child,'exit');child.kill('SIGTERM');await done;}rmSync(dir,{recursive:true,force:true});});
  const {key,date,startsAt}=seedClosedStudio(dir);
  const common={PATH:process.env.PATH,HOST:'127.0.0.1',PORT:'0',
    KIOSK_SERVICE_CONTEXT:'WO03_ISOLATED_ACCEPTANCE',ORPHAN_CLEANUP_MODE:'disabled',
    DATABASE_PATH:join(dir,'schedule.sqlite'),JSO_PUBLIC_BOARD:'enabled'};
  const configured={...common,JSO_STUDIO_AUTHORITY_MODE:'closed',JSO_STUDIO_AUTHORITY_DB:join(dir,'studio.sqlite'),
    JSO_STUDIO_AUTHORITY_KEY_FILE:join(dir,'authority.key'),JSO_STUDIO_AUTHORITY_MATTER:matter};
  for(const env of [
    {...common,JSO_STUDIO_AUTHORITY_MODE:'closed'},
    {...configured,HOST:'0.0.0.0'},
    {...configured,DATABASE_PATH:'/app/data/shooting-operations.sqlite'},
  ]){
    const attempt=spawnSync(process.execPath,['src/server.mjs'],{env,encoding:'utf8',timeout:6000});
    assert.notEqual(attempt.status,0);assert.match(attempt.stderr,/STUDIO_CLOSED_AUTHORITY_CONFIG_REQUIRED|G3_AUTHORITY_RECONCILIATION_STARTUP_BLOCKED/);
  }
  // The default entry reports its configured port, so reserve one before launch.
  const {createServer}=await import('node:net');
  const probe=createServer();
  await new Promise(r=>probe.listen(0,'127.0.0.1',r));
  const port=probe.address().port;
  await new Promise(r=>probe.close(r));
  child=spawn(process.execPath,['src/server.mjs'],{env:{...configured,PORT:String(port)},stdio:['ignore','pipe','pipe']});
  const output=await Promise.race([once(child.stdout,'data').then(([chunk])=>String(chunk)),
    once(child,'exit').then(([code])=>{throw Error('startup exited '+code);})]);
  assert.match(output,/listening on 127\.0\.0\.1/);
  const base='http://127.0.0.1:'+port;
  const authorize=(id,credential,more={})=>fetch(base+'/internal/studio-coordination/authorize',{
    method:'POST',headers:{'content-type':'application/json',...(credential&&{authorization:'Bearer '+credential}),...more},
    body:JSON.stringify({requestId:id})});
  const success=await authorize(matter,key);
  assert.equal(success.status,200);
  const {facts}=await success.json();
  assert.equal(facts.startsAt,date+'T13:30:00.000+08:00');
  assert.deepEqual(facts.planning.requestedSlot,{
    start:date+'T13:30:00.000+08:00',end:date+'T14:30:00.000+08:00',
    bufferMinutes:20,reservedUntil:date+'T14:50:00.000+08:00',feasibility:'feasible'
  });
  assert.deepEqual(facts.planning.suggestedWindows.map(slot=>slot.start),
    [date+'T09:00:00.000+08:00',date+'T10:20:00.000+08:00']);
  assert.equal(Date.parse(facts.startsAt),Date.parse(startsAt));
  assert.equal((await authorize(other,key)).status,403);
  assert.equal((await authorize(matter)).status,404);
  assert.equal((await authorize(matter,'q'.repeat(43))).status,404);
  assert.equal((await authorize(matter,key,{'x-forwarded-for':'127.0.0.1'})).status,404);
  const profile=await (await fetch(base+'/api/client-profile')).json();
  assert.equal(profile.publicBoard,true);
  assert.equal(Object.keys(profile).some(name=>name.startsWith('studioCoordination')),false);
  for(const path of ['/api/v3/studio-coordination/matters','/api/v3/business/studio-coordination/queue'])
    assert.equal((await fetch(base+path)).status,404);
  assert.equal((await fetch(base+'/api/v3/studio-coordination/matter',{method:'POST'})).status,404);
});

test('controlled owner recovery is explicit, digest-bound and separate from closed authority',async t=>{
  const {writeFileSync}=await import('node:fs');
  const {recoveryBinding}=await import('../src/studio-authority-startup.mjs');
  const {runtimeConfigDigest}=await import('../src/g3-core-startup-acceptance.mjs');
  const dir=mkdtempSync(join(tmpdir(),'studio-binding-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  seedClosedStudio(dir);
  const file=join(dir,'recovery.json'),coreKeyFile=join(dir,'core.key');
  writeFileSync(coreKeyFile,'X'.repeat(43),{mode:0o600});
  const config={origin:'https://owner.invalid',coreOrigin:'http://127.0.0.1:45110',
    storageId:'fixture-store',filename:join(dir,'studio.sqlite'),authorityKeyFile:join(dir,'authority.key'),
    coreKeyFile,grants:[{subject:'synthetic',orderId:'fixture-id'}]};
  const save=value=>writeFileSync(file,JSON.stringify(value),{mode:0o600});
  const env={HOST:'127.0.0.1',JSO_PUBLIC_BOARD:'enabled',JSO_BUSINESS_RUNTIME:'enabled',JSO_STUDIO_RECOVERY_FILE:file};
  assert.equal(recoveryBinding({}),null);
  save(config);
  const bound=runtimeConfigDigest(env);
  assert.ok(recoveryBinding(env));
  for(const override of [{HOST:'0.0.0.0'},{JSO_BUSINESS_RUNTIME:'disabled'},{JSO_PUBLIC_BOARD:'disabled'},
    {JSO_STUDIO_AUTHORITY_MODE:'closed',JSO_STUDIO_AUTHORITY_DB:config.filename,
     JSO_STUDIO_AUTHORITY_KEY_FILE:config.authorityKeyFile,JSO_STUDIO_AUTHORITY_MATTER:matter}]){
    assert.throws(()=>recoveryBinding({...env,...override}),/STUDIO_RECOVERY_CONFIG_INVALID/);
  }
  for(const override of [{coreOrigin:'https://offhost.invalid'},{grants:[]},{grants:[{subject:'*',orderId:'*'}]},
    {filename:'relative.sqlite'},{coreKeyFile:join(dir,'missing')},{newScope:true}]){
    save({...config,...override});
    assert.throws(()=>recoveryBinding(env),/STUDIO_RECOVERY_CONFIG_INVALID/);
  }
  save({...config,grants:[{subject:'synthetic',orderId:'different'}]});
  assert.notEqual(runtimeConfigDigest(env),bound);
});
