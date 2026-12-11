import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createStudioShootingDelivery} from '../src/studio-shooting-delivery.mjs';

test('confirmed shared-drive delivery is per color and version, only to the original currently mapped recipient',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE studio_collaborator (subject TEXT PRIMARY KEY,revoked INTEGER NOT NULL DEFAULT 0) STRICT;
    INSERT INTO studio_collaborator(subject) VALUES('chen'),('lin');
    CREATE TABLE studio_shooting_intake(id TEXT PRIMARY KEY,subject TEXT,payload TEXT) STRICT;`);
  db.prepare('INSERT INTO studio_shooting_intake VALUES(?,?,?)')
    .run('REQ-1','chen',JSON.stringify({sku:'A123',variants:[{color:'白色'},{color:'黑色'}]}));
  let reviewState='received';
  const d=createStudioShootingDelivery({db,clock:()=>0,writeAdmission:()=>true,
    authorizeOwner(owner){if(owner.subjectId!=='Jenn')throw Error('forbidden');},
    reviewStatus:()=>({state:reviewState}),shareRoots:[String.raw`\\company\studio`],
    recipientFor:subject=>subject==='chen'?'staff-chen':null});
  const input={owner:{subjectId:'Jenn'},id:'REQ-1',color:'白色',version:1,
    path:String.raw`\\company\studio\A123\white`,confirmed:true};
  assert.throws(()=>d.confirm(input),{code:'STUDIO_DELIVERY_ORDER_REQUIRED'});
  reviewState='order_closed';
  assert.throws(()=>d.confirm(input),{code:'STUDIO_DELIVERY_ORDER_REQUIRED'});
  reviewState='approved';
  assert.throws(()=>d.confirm({...input,path:'https://example.invalid/white'}),{code:'STUDIO_DELIVERY_INVALID'});
  assert.throws(()=>d.confirm({...input,path:String.raw`\\company\studio\..\private`}),{code:'STUDIO_DELIVERY_INVALID'});
  assert.throws(()=>d.confirm({...input,owner:{subjectId:'chen'}}),/forbidden/);
  assert.equal(d.confirm(input).items[0].notification,'pending');
  assert.deepEqual(d.confirm(input),d.view('chen','REQ-1'));
  assert.throws(()=>d.view('lin','REQ-1'),{code:'STUDIO_SHOOTING_NOT_FOUND'});
  const sent=[];
  const send=async packet=>{sent.push(packet);return {state:'accepted',receiptId:'transport-ok'};};
  assert.equal((await d.sendNext(send)).state,'accepted');
  assert.equal(d.view('chen','REQ-1').state,'partially_ready');
  assert.equal(sent[0].recipient,'staff-chen');
  assert.match(sent[0].text,/白色成片可领取/);
  assert.equal(d.confirm({...input,color:'黑色',path:'smb://company/studio/A123/black'}).state,'partially_ready');
  assert.equal((await d.sendNext(send)).state,'accepted');
  assert.equal(d.view('chen','REQ-1').state,'delivered');
  const revise={...input,version:2,path:'smb://company/studio/A123/white-v2'};
  d.confirm(revise);
  let unknowns=0;
  const uncertain=async()=>{unknowns++;throw Error('no definitive result');};
  assert.equal((await d.sendNext(uncertain)).state,'unknown');
  assert.equal((await d.sendNext(uncertain)).state,'empty');
  assert.equal(unknowns,1);
  assert.equal(d.view('chen','REQ-1').state,'partially_ready');
});
