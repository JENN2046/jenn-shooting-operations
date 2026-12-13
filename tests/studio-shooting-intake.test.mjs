import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createStudioShootingIntake} from '../src/studio-shooting-intake.mjs';

test('shooting intake preserves one receipt without assigning a slot and keeps colleague/asset boundaries', t => {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE studio_collaborator(subject TEXT PRIMARY KEY, revoked INTEGER NOT NULL DEFAULT 0) STRICT; INSERT INTO studio_collaborator(subject) VALUES('chen'),('lin');");
  let allow=true;
  const service=createStudioShootingIntake({db, clock:()=>Date.parse('2026-12-11T12:00:00Z'),
    writeAdmission:()=>allow,
    mayAttach:({subject,intakeId,attachmentId})=>subject==='chen'&&intakeId===body.id&&attachmentId==='fixture-pdf'});
  const body={id:'00000000-1111-4222-8333-000000000000',sku:'A123',variants:[
    {color:'白色',shots:['3D图','细节图'],sample:'ready',sampleEta:null},
    {color:'黑色',shots:['功能图'],sample:'pending',sampleEta:'2026-12-13'}
  ],desiredDate:'2026-12-18',note:'白色先交',attachmentIds:['fixture-pdf']};
  assert.throws(()=>service.submit('lin',body),{code:'STUDIO_SHOOTING_ATTACHMENT_FORBIDDEN'});
  const receipt=service.submit('chen',body);
  assert.equal(receipt.state,'received');
  assert.equal(receipt.request.variants.length,2);
  assert.equal(receipt.request.note,'白色先交');
  assert.equal(Object.hasOwn(receipt,'scheduledAt'),false);
  allow=false;
  assert.deepEqual(service.submit('chen',body),receipt);
  assert.throws(()=>service.submit('chen',{...body,id:'00000000-1111-4222-8333-000000000001'}),{code:'WRITE_ADMISSION_DISABLED'});
  assert.throws(()=>service.submit('chen',{...body, note:'另一份申请'}),{code:'STUDIO_SHOOTING_CHANGED'});
  assert.throws(()=>service.submit('chen',{...body, desiredDate:'2026-02-30'}),{code:'STUDIO_SHOOTING_INVALID'});
  assert.throws(()=>service.submit('lin',body),{code:'STUDIO_SHOOTING_NOT_FOUND'});
  assert.throws(()=>service.get('lin',body.id),{code:'STUDIO_SHOOTING_NOT_FOUND'});
  db.exec("UPDATE studio_collaborator SET revoked=1 WHERE subject='chen'");
  assert.throws(()=>service.get('chen',body.id),{code:'STUDIO_COLLEAGUE_REQUIRED'});
  assert.equal(db.prepare('SELECT count(*) n FROM studio_shooting_intake').get().n,1);
});

test('shooting intake HTTP is opt-in, requires same-origin writes and a verified colleague session', async t => {
  const {createServer}=await import('node:http');
  const {createStudioCoordinationRuntime}=await import('../src/studio-coordination-submit.mjs');
  const {randomUUID}=await import('node:crypto');
  const orderDb=new DatabaseSync(':memory:');
  let runtime;
  const server=createServer(async (req,res)=>{
    if(!await runtime.handle(req,res,new URL(req.url,origin))) res.writeHead(404).end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const root=origin+'/api/v3/studio-coordination/';
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));runtime?.close();orderDb.close();});
  const options={origin,filename:':memory:',orderDb,authorityKey:'x'.repeat(43),
    allowLoopback:true,core:{submit:async()=>assert.fail('intake must not dispatch'),receipt:async()=>null}};
  runtime=createStudioCoordinationRuntime(options);
  const post=(segment,data,headers={})=>fetch(root+segment,{method:'POST',
    headers:{origin,'content-type':'application/json',...headers},body:JSON.stringify(data)});
  const record={id:randomUUID(),sku:'A123',variants:[
    {color:'白色',shots:['细节图'],sample:'ready',sampleEta:null}
  ],desiredDate:'2026-12-18',attachmentIds:[],note:''};
  assert.equal((await post('shooting-intake',record)).status,404);
  runtime.close();
  const staged=new Map();
  const uploadStore={
    save(file){assert.match(file.operationId,/^coffer-intake:/);assert.equal(file.buffer.toString(),'%PDF-test');
      staged.set('fixture-pdf',file.operationId);
      return {ok:true,upload:{id:'fixture-pdf',name:file.originalName,kind:file.kind,size:file.buffer.length}};
    },
    owns:({operationId,attachmentId})=>staged.get(attachmentId)===operationId,
    retain:({operationId,attachmentIds})=>attachmentIds.every(id=>staged.get(id)===operationId)
  };
  runtime=createStudioCoordinationRuntime({...options,shootingIntake:{writeAdmission:()=>true,uploadStore}});
  assert.equal((await post('shooting-intake',record)).status,401);
  const signIn=async subject=>(await post('redeem',{code:runtime.issueVerifiedInvite({subject,label:subject})}))
    .headers.get('set-cookie').split(';')[0];
  const cookie=await signIn('chen'), other=await signIn('lin');
  const view=root+'shooting-application';
  assert.equal((await fetch(view)).status,401);
  const page=await fetch(view,{headers:{cookie}});
  assert.equal(page.status,200);
  const html=await page.text();
  assert.match(html,/期望交付日期/);
  assert.match(html,/board-visitor\.css/);
  assert.match(html,/data-public-board/);
  const css=await fetch(root+'shooting-intake.css');
  assert.equal(css.status,200);
  assert.match(await css.text(),/var\(--board-paper\)/);
  assert.equal((await fetch(root+'shooting-intake.js',{headers:{cookie}})).status,200);
  assert.equal((await post('shooting-intake',record,{cookie,origin:'https://untrusted.invalid'})).status,403);
  const uploadUrl=root+'shooting-intake/uploads?id='+record.id+'&kind=attachment';
  const upload=(session)=>fetch(uploadUrl,{method:'POST',headers:{origin,cookie:session,
    'content-type':'application/pdf','x-file-name':'test.pdf'},body:'%PDF-test'});
  assert.equal((await post('shooting-intake',{...record,attachmentIds:['fixture-pdf']},{cookie})).status,403);
  assert.equal((await upload(cookie)).status,201);
  assert.equal((await upload(other)).status,404);
  const received=await post('shooting-intake',{...record,attachmentIds:['fixture-pdf']},{cookie});
  assert.equal(received.status,202);
  const receipt=await received.json();
  assert.deepEqual(receipt.request.attachmentIds,['fixture-pdf']);
  assert.equal((await upload(cookie)).status,409);
  const url=root+'shooting-intake?id='+record.id;
  assert.equal((await fetch(url,{headers:{cookie:other}})).status,404);
  assert.deepEqual(await (await fetch(url,{headers:{cookie}})).json(),receipt);
  runtime.revoke('chen');
  assert.equal((await fetch(url,{headers:{cookie}})).status,401);
});

test('intake uses existing JSO file storage and quota checks without publishing a reference', async t => {
  const {launch}=await import('./support/first-launch-v3-fixture.mjs');
  const {studioShootingUploadPort}=await import('../src/studio-shooting-upload-port.mjs');
  const {readFileSync}=await import('node:fs');
  const {join}=await import('node:path');
  const workspace=await launch();
  t.after(()=>workspace.close());
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec("CREATE TABLE studio_collaborator(subject TEXT PRIMARY KEY, revoked INTEGER NOT NULL DEFAULT 0) STRICT; INSERT INTO studio_collaborator(subject) VALUES('chen'),('lin')");
  const store=workspace.server.store;
  const operationId='80000000-1111-4222-8333-000000000000';
  const service=createStudioShootingIntake({db,writeAdmission:()=>true,uploadStore:studioShootingUploadPort(store)});
  const file={originalName:'synthetic.pdf',contentType:'application/pdf',kind:'attachment',buffer:Buffer.from('%PDF-1.7\n%%EOF')};
  assert.throws(()=>service.upload('chen',operationId,{...file,buffer:Buffer.from('not a PDF')}),{code:'UPLOAD_SIGNATURE_MISMATCH'});
  const {upload}=service.upload('chen',operationId,file);
  assert.deepEqual(service.upload('chen',operationId,file).upload,upload);
  assert.throws(()=>service.upload('lin',operationId,file),{code:'STUDIO_SHOOTING_NOT_FOUND'});
  const row=store.db.prepare('SELECT * FROM uploads WHERE id=?').get(upload.id);
  assert.equal(row.claimed_task_id,null);
  assert.deepEqual(readFileSync(join(store.uploadRoot,row.stored_name)),file.buffer);
  const receipt=service.submit('chen',{id:operationId,sku:'A123',variants:[{color:'白色',shots:['细节图'],sample:'ready',sampleEta:null}],
    desiredDate:'2026-12-18',note:'',attachmentIds:[upload.id]});
  assert.equal(receipt.state,'received');
  assert.deepEqual(receipt.request.attachmentIds,[upload.id]);
  assert.equal(store.cleanupOrphanUploads({operationId:row.operation_id,dryRun:true}).candidates,0);
  const otherId='80000000-1111-4222-8333-000000000001';
  assert.ok(service.upload('chen',otherId,file).upload);
  assert.equal(store.cleanupOrphanUploads({operationId:'coffer-intake:'+otherId,dryRun:true}).candidates,1);
});

test('only current JSO owner converts a verified intake once; applicant sees authoritative approval, not a reservation',async t=>{
  const {launch,submission}=await import('./support/first-launch-v3-fixture.mjs');
  const {createStudioShootingReview}=await import('../src/studio-shooting-review.mjs');
  const {createTrustedPrincipal}=await import('../src/authorization-v2.mjs');
  const {randomUUID}=await import('node:crypto');
  const f=await launch();
  t.after(()=>f.close());
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec("PRAGMA foreign_keys=ON;CREATE TABLE studio_collaborator(subject TEXT PRIMARY KEY, label TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0) STRICT; INSERT INTO studio_collaborator(subject,label) VALUES('chen','小陈')");
  const orders=f.server.store.db;
  const intake=createStudioShootingIntake({db,writeAdmission:()=>true});
  const review=createStudioShootingReview({db,orders,ownerSubjectId:'Jenn',writeAdmission:()=>true});
  const body={id:randomUUID(),sku:'CT-123',variants:[{color:'白色',shots:['细节图'],sample:'ready',sampleEta:null}],
    desiredDate:'2026-10-14',note:'',attachmentIds:[]};
  intake.submit('chen',body);
  const principal=(subjectId,role,resourceIds)=>createTrustedPrincipal({subjectId,role,resourceIds}).principal;
  const owner=principal('Jenn','administrator',[f.resourceId]);
  const blocked=principal('other','administrator',['OTHER']);
  const reader=principal('other','submitter',[f.resourceId]);
  const stillAuthorized=()=>true;
  assert.throws(()=>review.list({owner:blocked,stillAuthorized}),{code:'STUDIO_OWNER_REQUIRED'});
  assert.throws(()=>review.list({owner:reader,stillAuthorized}),{code:'STUDIO_OWNER_REQUIRED'});
  assert.throws(()=>review.list({owner:principal('other','administrator',[f.resourceId]),stillAuthorized}),{code:'STUDIO_OWNER_REQUIRED'});
  assert.equal(review.list({owner,stillAuthorized}).items[0].state,'received');
  const revisions=(await f.state()).revisions;
  const input={confirmed:true,expectedScheduleRevision:revisions.scheduleRevision,
    expectedProjectionRevision:revisions.projectionRevision,submission:{...submission(1),sku:'ignored fake',requestedBy:'ignored fake'}};
  let writes=0;
  const createOrder=async ({command})=>{
    writes++;
    const result=await f.call('/api/v3/business/requests',command);
    assert.equal(result.status,200,JSON.stringify(result.body));
    throw Error('connection was lost after commit');
  };
  const args={id:body.id,owner,stillAuthorized,input,createOrder};
  await assert.rejects(review.approve({...args,stillAuthorized:()=>false}),{code:'STUDIO_OWNER_REQUIRED'});
  const result=await review.approve(args);
  assert.equal(result.state,'approved');
  assert.deepEqual(result.sessions,[]);
  assert.equal((await f.state()).revisions.scheduleRevision,revisions.scheduleRevision);
  assert.deepEqual(await review.approve({...args,input:null}),result);
  assert.equal(writes,1);
  const order=orders.prepare('SELECT sku,requested_by,desired_date FROM requests_v2 WHERE id=?').get(result.orderId);
  assert.deepEqual({...order},{sku:'CT-123',requested_by:'小陈',desired_date:'2026-10-14'});
  const second={...body,id:randomUUID()};
  intake.submit('chen',second);
  const uncertain={...args,id:second.id,createOrder:()=>{writes++;throw Error('outcome unknown');}};
  assert.deepEqual(await review.approve(uncertain),{state:'review_unknown'});
  assert.deepEqual(await review.approve(uncertain),{state:'review_unknown'});
  assert.equal(writes,2);
  assert.deepEqual(await review.approve({...uncertain,input:{...input,retryRejected:true}}),{state:'review_unknown'});
  assert.equal(writes,2);

  const third={...body,id:randomUUID()};
  intake.submit('chen',third);
  const fresh=(await f.state()).revisions;
  const realOrder=async ({command})=>{writes++;return (await f.call('/api/v3/business/requests',command)).body;};
  const corrected={...input,expectedScheduleRevision:fresh.scheduleRevision,expectedProjectionRevision:fresh.projectionRevision};
  const stale={...args,id:third.id,input:{...corrected,expectedProjectionRevision:fresh.projectionRevision-1},createOrder:realOrder};
  assert.deepEqual(await review.approve(stale),{state:'review_required'});
  const op='coffer-intake:'+third.id;
  assert.equal(orders.prepare('SELECT 1 FROM operations WHERE operation_id=?').get(op),undefined);
  assert.deepEqual(await review.approve({...stale,input:corrected}),{state:'review_required'});
  const retry={...stale,input:{...corrected,retryRejected:true}};
  const [resolved, concurrent]=await Promise.all([review.approve(retry),review.approve(retry)]);
  assert.equal(resolved.state,'approved');
  assert.ok(['review_unknown','approved'].includes(concurrent.state));
  assert.deepEqual(await review.approve(retry),resolved);
  assert.equal(writes,4);
  assert.equal(orders.prepare('SELECT count(*) n FROM requests_v2 WHERE source_operation_id=?').get(op).n,1);

  for(let i=0;i<32;i++)intake.submit('chen',{...body,id:randomUUID(),sku:'PAGED-'+i});
  const first=review.list({owner,stillAuthorized});
  assert.equal(first.items.length,30);
  const rest=review.list({owner,stillAuthorized,cursor:first.nextCursor});
  assert.equal(rest.items.length,5);
  assert.equal(rest.nextCursor,null);
  assert.equal(new Set([...first.items,...rest.items].map(row=>row.id)).size,35);
  assert.throws(()=>review.list({owner,stillAuthorized,cursor:'invalid'}),{code:'STUDIO_SHOOTING_CURSOR_INVALID'});
  assert.throws(()=>review.list({owner:reader,stillAuthorized,cursor:first.nextCursor}),{code:'STUDIO_OWNER_REQUIRED'});
});
