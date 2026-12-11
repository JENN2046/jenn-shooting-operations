import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {assertKnownSchema} from '../src/sqlite-schema-v2.mjs';
import {statSync} from 'node:fs';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {launch} from './support/first-launch-v3-fixture.mjs';

test('normal JSO server can start an isolated shooting flow without opening the legacy coordination routes',async t=>{
  const f=await launch(); t.after(()=>f.close());
  const spare=createServer();
  await new Promise(resolve=>spare.listen(0,'127.0.0.1',resolve));
  const port=spare.address().port,origin='http://127.0.0.1:'+port;
  await new Promise(resolve=>spare.close(resolve));
  f.server.store.close();
  const filename=join(f.dataRoot,'shooting-intake-private.sqlite');
  const config={filename,origin,allowLoopback:true,ownerSubjectId:'Jenn',
    shareRoots:['smb://synthetic.example/studio'],
    verifiedBindings:[{subject:'chen',label:'小陈',staffId:'coffer-test-chen',statusToken:'s'.repeat(43)}]};
  const candidate=f.createServer('enabled',{studioShootingConfig:config});
  const closed=once(candidate.server,'close');
  t.after(async()=>{candidate.shutdown('TEST_CLOSE');await candidate.shutdownCompletion;});
  await new Promise(resolve=>candidate.server.listen(port,'127.0.0.1',resolve));
  assert.equal(statSync(filename).mode&0o777,0o600);
  const api='/api/v3/studio-coordination/';
  const http=(url,options={})=>fetch(url,{...options,headers:{...options.headers,connection:'close'}});
  const bind=candidate.studioShooting.issueInviteFor('chen');
  assert.throws(()=>candidate.studioShooting.issueInviteFor('unmapped'),/STUDIO_SHOOTING_VERIFIED_BINDING_REQUIRED/);
  const invite=await http(origin+api+'redeem',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({code:bind})});
  assert.equal(invite.status,200);
  const cookie=invite.headers.get('set-cookie').split(';')[0];
  const status=async(path,headers={})=>(await http(origin+path,{headers})).status;
  assert.equal(await status(api+'shooting-application',{cookie}),200);
  assert.equal(await status(api+'shooting-application'),401);
  assert.equal(await status(api+'availability'),404);
  assert.equal(await status(api+'matter',{cookie}),404);
  assert.equal(await status('/internal/studio-coordination/authorize'),404);
  assert.equal(await status('/api/v3/business/shooting-intake'),401);
  const id=randomUUID(), write=(path,body,headers={})=>http(origin+api+path,{method:'POST',body,headers:{origin,cookie,...headers}});
  const upload=await write('shooting-intake/uploads?kind=attachment&id='+id,'%PDF-1.7\n%%EOF',
    {'content-type':'application/pdf','x-file-name':'synthetic.pdf'});
  assert.equal(upload.status,201);
  const uploadId=(await upload.json()).upload.id;
  const app={id,sku:'RESTART',variants:[{color:'白色',shots:['细节图'],sample:'ready',sampleEta:null}],
    desiredDate:'2026-10-14',note:'第一行\r\n第二行',attachmentIds:[uploadId]};
  const send=body=>write('shooting-intake',JSON.stringify(body),{'content-type':'application/json'});
  for(const note of ['a\u0000b','a\u007fb','x'.repeat(601)])assert.equal((await send({...app,note})).status,400);
  const saved=await send(app);
  assert.equal(saved.status,202);
  assert.equal((await saved.json()).request.note,'第一行\n第二行');
  assert.equal((await send({...app,note:'第一行\n第二行'})).status,202);
  candidate.shutdown('TEST_CLOSE');
  await closed;
  await candidate.shutdownCompletion;

  // A real server restart opens the same order DB with the feature disabled.
  const disabled=f.createServer('enabled');
  await new Promise(resolve=>disabled.server.listen(port,'127.0.0.1',resolve));
  try {
    assert.equal(await status(api+'shooting-intake?id='+id,{cookie}),404);
    assert.equal(disabled.store.db.prepare('SELECT operation_id FROM studio_shooting_retained_upload WHERE upload_id=?').get(uploadId).operation_id,'coffer-intake:'+id);
    assert.equal(disabled.store.cleanupOrphanUploads({operationId:'coffer-intake:'+id,dryRun:true}).candidates,0);
  } finally {disabled.shutdown('TEST_CLOSE');await disabled.shutdownCompletion;}

  const restarted=f.createServer('enabled',{studioShootingConfig:config});
  await new Promise(resolve=>restarted.server.listen(port,'127.0.0.1',resolve));
  try {
    const got=await http(origin+api+'shooting-intake?id='+id,{headers:{cookie}});
    assert.equal(got.status,200);
    const receipt=await got.json();
    assert.deepEqual(receipt.request.attachmentIds,[uploadId]);
    assert.equal(receipt.request.note,'第一行\n第二行');
  } finally {restarted.shutdown('TEST_CLOSE');await restarted.shutdownCompletion;}

  const db=new DatabaseSync(f.filename);
  try {
    db.exec('BEGIN; DROP TABLE studio_shooting_retained_upload; CREATE TABLE studio_shooting_retained_upload (wrong TEXT) STRICT;');
    assert.throws(()=>assertKnownSchema(db),{code:'SCHEMA_STRUCTURE_MISMATCH'});
  } finally {if(db.isTransaction)db.exec('ROLLBACK');db.close();}
});
