import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createStudioShootingDelivery} from '../src/studio-shooting-delivery.mjs';
import {createStudioShootingDingTalkSender} from '../src/studio-shooting-dingtalk.mjs';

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

test('an unmapped older recipient leaves its delivery pending without blocking verified recipients',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE studio_collaborator (subject TEXT PRIMARY KEY,revoked INTEGER NOT NULL DEFAULT 0) STRICT;
    INSERT INTO studio_collaborator(subject) VALUES('older'),('later');
    CREATE TABLE studio_shooting_intake(id TEXT PRIMARY KEY,subject TEXT,payload TEXT) STRICT;`);
  const mappings=new Map([['later','verified-later']]);
  let time=0;
  const d=createStudioShootingDelivery({db,clock:()=>++time,writeAdmission:()=>true,
    authorizeOwner:owner=>assert.equal(owner.subjectId,'Jenn'),
    reviewStatus:()=>({state:'shooting_completed'}),shareRoots:['smb://fixture.example/studio'],
    recipientFor:subject=>mappings.get(subject)});
  for(const subject of ['older','later']){
    db.prepare('INSERT INTO studio_shooting_intake VALUES(?,?,?)')
      .run(subject,subject,JSON.stringify({sku:subject,variants:[{color:'白色'}]}));
    d.confirm({owner:{subjectId:'Jenn'},id:subject,color:'白色',version:1,confirmed:true,
      path:'smb://fixture.example/studio/'+subject});
  }
  const sent=[];
  const send=async intent=>{sent.push(intent.recipient);return {state:'accepted',receiptId:'ok-'+intent.id};};
  assert.equal((await d.sendNext(send)).state,'accepted');
  assert.deepEqual(sent,['verified-later']);
  assert.equal((await d.sendNext(send)).state,'unverified');
  assert.equal(d.view('older','older').items[0].notification,'pending');
  assert.equal(d.view('later','later').state,'delivered');
  mappings.set('older','verified-older');
  assert.equal((await d.sendNext(send)).state,'accepted');
  assert.equal((await d.sendNext(send)).state,'empty');
  assert.deepEqual(sent,['verified-later','verified-older']);
});

test('only pre-dispatch failures are definite non-sends; ambiguous batchSend outcomes never qualify',async()=>{
  const packet={recipient:'staff',text:'SYNTHETIC'};
  const sender=fetcher=>createStudioShootingDingTalkSender({clientId:'test',clientSecret:'test',robotCode:'fixture',fetcher});
  let calls=0;
  const invalid=sender(async()=>{calls++;throw Error('unexpected');});
  assert.equal((await invalid({...packet,recipient:''})).state,'not_sent');
  assert.equal((await invalid({...packet,text:''})).state,'not_sent');
  assert.equal(calls,0);
  for(const response of [()=>{throw Error('timeout');},()=>new Response('',{status:403}),()=>new Response('{'),()=>Response.json({})]){
    const visited=[];
    const failed=sender(async url=>{visited.push(url);return response();});
    assert.equal((await failed(packet)).state,'not_sent');
    assert.equal(visited.length,1);
    assert.match(visited[0],/accessToken$/);
    const ambiguous=sender(async url=>url.endsWith('/accessToken')?Response.json({accessToken:'token'}):response());
    assert.equal((await ambiguous(packet)).state,'unknown');
  }
});

test('closed orders do not block another delivery; cancellation during token acquisition prevents the DM',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE studio_collaborator (subject TEXT PRIMARY KEY,revoked INTEGER NOT NULL DEFAULT 0) STRICT;
    INSERT INTO studio_collaborator(subject) VALUES('chen');
    CREATE TABLE studio_shooting_intake(id TEXT PRIMARY KEY,subject TEXT,payload TEXT) STRICT;`);
  const closed=new Set();
  let time=0;
  const d=createStudioShootingDelivery({db,clock:()=>++time,writeAdmission:()=>true,
    authorizeOwner:owner=>assert.equal(owner.subjectId,'Jenn'),
    reviewStatus:id=>({state:closed.has(id)?'order_closed':'shooting_completed'}),
    shareRoots:['smb://fixture.example/studio'],recipientFor:()=> 'staff'});
  for(const id of ['cancelled','duringToken','active']){
    db.prepare('INSERT INTO studio_shooting_intake VALUES(?,?,?)').run(id,'chen',JSON.stringify({sku:id,variants:[{color:'白色'}]}));
    d.confirm({owner:{subjectId:'Jenn'},id,color:'白色',version:1,confirmed:true,path:'smb://fixture.example/studio/'+id});
  }
  closed.add('cancelled');
  const sent=[];
  const send=createStudioShootingDingTalkSender({clientId:'test',clientSecret:'test',robotCode:'fixture',fetcher:async (url,opts)=>{
    if(url.endsWith('/accessToken')){
      closed.add('duringToken');
      return Response.json({accessToken:'test'});
    }
    sent.push(JSON.parse(JSON.parse(opts.body).msgParam).content);
    return Response.json({processQueryKey:'ok'});
  }});
  assert.equal((await d.sendNext(send)).state,'not_sent');
  assert.equal((await d.sendNext(send)).state,'accepted');
  assert.equal((await d.sendNext(send)).state,'empty');
  assert.equal(sent.length,1);
  assert.match(sent[0],/^active /);
  assert.throws(()=>d.ownerItems({owner:{subjectId:'chen'}},[]));
  const retainedItems=d.ownerItems({owner:{subjectId:'Jenn'}},[...closed].map(id=>({id,state:'order_closed'})));
  for(const {id,deliveries:[retained]} of retainedItems){
    assert.equal(retained.notification,'withheld');
    assert.equal(retained.retryId,undefined);
    assert.ok(retained.path.endsWith('/'+id));
    assert.deepEqual(d.view('chen',id).items,[]);
  }
});
