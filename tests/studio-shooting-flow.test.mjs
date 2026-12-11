import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {launch,submission} from './support/first-launch-v3-fixture.mjs';
import {createTrustedPrincipal} from '../src/authorization-v2.mjs';
import {createStudioCoordinationRuntime} from '../src/studio-coordination-submit.mjs';
import {studioShootingUploadPort} from '../src/studio-shooting-upload-port.mjs';
import {createStudioShootingDingTalkSender} from '../src/studio-shooting-dingtalk.mjs';
import {createSqliteSchedulingQuiescenceV1} from '../src/sqlite-scheduling-quiescence-v1.mjs';

test('one synthetic JSO application goes from private form and attached PDF to human approval and delivery', async t=>{
  const f=await launch(); t.after(()=>f.close());
  const owner=createTrustedPrincipal({subjectId:'Jenn',role:'administrator',resourceIds:[f.resourceId]}).principal;
  const token='synthetic-owner', nativeCalls=[];
  let runtime;
  const server=createServer(async (req,res)=>{
    if(!await runtime.handle(req,res,new URL(req.url,origin),{
      authenticateOwner:()=>req.headers.authorization===token?owner:null,
      isCurrentOwner:p=>p===owner,
      createOrder: async ({command})=>{
        nativeCalls.push(command);
        return (await f.call('/api/v3/business/requests',command)).body;
      }
    }))res.writeHead(404).end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port, api='/api/v3/studio-coordination';
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));runtime?.close();});
  runtime=createStudioCoordinationRuntime({origin,filename:':memory:',orderDb:f.server.store.db,allowLoopback:true,
    authorityKey:'z'.repeat(43),core:{submit:()=>assert.fail('shooting intake must not dispatch Work'),receipt:()=>null},
    shootingIntake:{writeAdmission:()=>true,uploadStore:studioShootingUploadPort(f.server.store),
      enableReview:true,ownerSubjectId:'Jenn',channelStatusSubject:token=>token==='s'.repeat(43)?'chen':token==='l'.repeat(43)?'lin':null,
      delivery:{shareRoots:['smb://fixture.example/studio'],recipientFor:s=>s==='chen'?'staff-chen':null}}});
  const post=(path,payload,headers={})=>fetch(origin+path,{method:'POST',headers:{origin,'content-type':'application/json',...headers},body:JSON.stringify(payload)});
  const signin=async subject=>(await post(api+'/redeem',{code:runtime.issueVerifiedInvite({subject,label:subject})})).headers.get('set-cookie').split(';')[0];
  const chen=await signin('chen'), lin=await signin('lin');
  assert.equal((await fetch(origin+api+'/shooting-application',{headers:{cookie:chen}})).status,200);
  const id=randomUUID(), pdf=Buffer.from('%PDF-1.7\n%%EOF');
  const upload=await fetch(origin+api+'/shooting-intake/uploads?kind=attachment&id='+id,{
    method:'POST',headers:{origin,cookie:chen,'content-type':'application/pdf','x-file-name':'synthetic.pdf'},body:pdf});
  assert.equal(upload.status,201);
  const {upload:{id:attachmentId}}=await upload.json();
  const before=(await f.state()).revisions;
  const variant=(color)=>({color,shots:['细节图'],sample:'ready',sampleEta:null});
  const recorded=await post(api+'/shooting-intake',{id,sku:'SYN-COFFER',variants:[variant('白色'),variant('黑色')],
    desiredDate:'2026-10-13',note:'白色先交\r\n黑色后补',attachmentIds:[attachmentId]},{cookie:chen});
  assert.equal(recorded.status,202);
  const acceptedIntake=await recorded.json();
  assert.equal(acceptedIntake.state,'received');
  assert.equal(acceptedIntake.request.note,'白色先交\n黑色后补');
  assert.equal(nativeCalls.length,0);
  assert.deepEqual((await f.state()).revisions,before);
  const ownerBase='/api/v3/business/shooting-intake/'+id;
  const review=origin+'/api/v3/business/shooting-intake-review';
  assert.equal((await fetch(review,{headers:{cookie:chen}})).status,401);
  const page=await (await fetch(review,{headers:{authorization:token}})).text();
  const sample=page.match(/<select name="sampleStatus" required>([\s\S]*?)<\/select>/u)?.[1];
  assert.ok(sample);
  assert.doesNotMatch(sample,/selected/u);
  assert.deepEqual([...sample.matchAll(/<option value="([^"]*)"/gu)].map(m=>m[1]),['','unavailable','inTransit','arrivedVerified']);
  const ref=origin+ownerBase+'/attachments/'+attachmentId;
  assert.equal((await fetch(ref,{headers:{cookie:chen}})).status,401);
  const downloaded=await fetch(ref,{headers:{authorization:token}});
  assert.equal(downloaded.status,200);
  assert.match(downloaded.headers.get('content-disposition'),/^attachment;/);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),pdf);
  const approval={confirmed:true,expectedScheduleRevision:before.scheduleRevision,expectedProjectionRevision:before.projectionRevision,submission:{...submission(1),note:acceptedIntake.request.note}};
  assert.equal((await post(ownerBase+'/approve',approval,{cookie:chen})).status,401);
  const db=f.server.store.db, maintenance=createSqliteSchedulingQuiescenceV1({db,now:()=>new Date('2026-10-12T00:00:00.000Z')});
  const lease=maintenance.acquire({leaseId:'COFFER-FIXTURE-MAINTENANCE',owner:'Jenn'});
  const ownerPost=body=>post(ownerBase+'/approve',body,{authorization:token});
  try {
    assert.equal((await (await ownerPost(approval)).json()).state,'review_required');
    assert.equal(db.prepare('SELECT 1 FROM operations WHERE operation_id=?').get('coffer-intake:'+id),undefined);
    assert.deepEqual((await f.state()).revisions,before);
    assert.equal(nativeCalls.length,1);
  } finally {maintenance.release(lease);}
  assert.equal((await (await ownerPost(approval)).json()).state,'review_required');
  assert.equal(nativeCalls.length,1);
  const approved=await (await ownerPost({...approval,retryRejected:true})).json();
  assert.equal(approved.state,'approved',JSON.stringify(approved));
  assert.equal(f.server.store.db.prepare('SELECT claimed_task_id FROM uploads WHERE id=?').get(attachmentId).claimed_task_id,approved.orderId);
  assert.equal((await f.state()).revisions.scheduleRevision,before.scheduleRevision);
  assert.deepEqual(await (await ownerPost({...approval,retryRejected:true})).json(),approved);
  assert.equal(nativeCalls.length,2);
  assert.equal(db.prepare('SELECT count(*) n FROM requests_v2 WHERE source_operation_id=?').get('coffer-intake:'+id).n,1);
  const r=(await f.state()).revisions;
  await f.ok('/api/v3/business/requests/'+approved.orderId+'/duration',{
    operationId:'SYN-COFFER-DURATION',requestId:approved.orderId,expectedScheduleRevision:r.scheduleRevision,
    expectedProjectionRevision:r.projectionRevision,durationMinutes:30});
  const proposed=await f.ok('/api/v3/business/proposals',{operationId:'SYN-COFFER-PLANNING',
    planningWindowStart:'2026-10-12T00:00:00.000Z',planningWindowEnd:'2026-10-12T16:00:00.000Z',resourceScope:[f.resourceId]});
  const proposal=proposed.proposal, options=JSON.parse(proposal.proposedItemsJson);
  assert.equal(options.length,1);
  await f.ok('/api/v3/proposals/'+proposal.proposalId+'/decisions',{decisionId:'SYN-COFFER-CONFIRM',proposalId:proposal.proposalId,
    decisionType:'accept',selectedProposalItemIds:options.map(i=>i.proposalItemId),decisionNote:null,reasonCode:null});
  const get=async cookie=>fetch(origin+api+'/shooting-intake?id='+id,{headers:{cookie}});
  assert.equal((await (await get(chen)).json()).state,'scheduled');
  assert.equal((await get(lin)).status,404);
  const session=(await f.state()).sessions.find(row=>row.requestIds.includes(approved.orderId));
  assert.ok(session);
  f.setTime(session.plannedStart);
  await f.ok('/api/v3/business/run-events',{eventId:'COFFER-RUN-START',runId:'COFFER-RUN',scheduleItemId:session.id,eventType:'start',expectedRunRevision:0});
  f.setTime(session.plannedEnd);
  await f.ok('/api/v3/business/run-events',{eventId:'COFFER-RUN-COMPLETE',runId:'COFFER-RUN',scheduleItemId:session.id,eventType:'complete',expectedRunRevision:1});
  assert.equal(f.server.store.db.prepare('SELECT request_lifecycle FROM requests_v2 WHERE id=?').get(approved.orderId).request_lifecycle,'fulfilled');
  const shot=await (await get(chen)).json();
  assert.equal(shot.state,'shooting_completed');
  assert.equal(shot.delivery,undefined);
  const pending=[];
  const send=createStudioShootingDingTalkSender({
    clientId:'synthetic-key',clientSecret:'synthetic-secret',robotCode:'synthetic-coffer',
    fetcher:async (url,options)=>{
      const body=JSON.parse(options.body);
      assert.equal(options.redirect,'error');
      if(url.endsWith('/oauth2/accessToken')){
        assert.equal(body.appKey,'synthetic-key');
        return Response.json({accessToken:'synthetic-lease'});
      }
      assert.equal(url,'https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend');
      assert.equal(options.headers['x-acs-dingtalk-access-token'],'synthetic-lease');
      assert.deepEqual(body.userIds,['staff-chen']);
      assert.equal(body.robotCode,'synthetic-coffer');
      pending.push({recipient:body.userIds[0],text:JSON.parse(body.msgParam).content});
      return Response.json({processQueryKey:'SYN-COFFER-DM-'+pending.length});
    }
  });
  assert.equal((await runtime.sendShootingDelivery(send)).state,'empty');
  const queue=origin+'/api/v3/business/shooting-intake';
  const list=async (url,headers={authorization:token})=>fetch(url,{headers});
  const ownerItems=async()=>(await (await list(queue)).json()).items.find(item=>item.id===id).deliveries;
  const deliver=(body,headers={authorization:token})=>post(ownerBase+'/delivery',body,headers);
  for(const [color,version,slug,state] of [['白色',1,'white','partially_ready'],['黑色',1,'black','delivered'],['白色',2,'white-v2','delivered']]){
    const command={color,version,path:'smb://fixture.example/studio/'+slug,confirmed:true};
    const result=await deliver(command);
    assert.equal(result.status,200,JSON.stringify(await result.clone().json()));
    if(slug==='white'){
      assert.equal((await ownerItems())[0].notification,'pending');
      const failed=createStudioShootingDingTalkSender({clientId:'test',clientSecret:'test',robotCode:'fixture',
        fetcher:async()=>{throw Error('token unavailable');}});
      let prior;
      for(let i=0;i<2;i++){
        assert.equal((await runtime.sendShootingDelivery(failed)).state,'not_sent');
        assert.equal((await deliver(command)).status,200);
        assert.equal((await runtime.sendShootingDelivery(send)).state,'empty');
        const [failedItem]=await ownerItems();
        assert.equal(failedItem.notification,'not_sent');
        assert.ok(failedItem.retryId);
        const recipient=(await (await get(chen)).json()).delivery.items[0];
        assert.equal(recipient.notification,'not_sent');
        assert.equal(recipient.retryId,undefined);
        if(prior)assert.equal((await deliver(prior)).status,409);
        prior={...command,retryId:failedItem.retryId};
        assert.equal((await deliver(prior,{cookie:chen})).status,401);
        assert.equal((await deliver(prior)).status,200);
        assert.equal((await deliver(prior)).status,409);
        assert.equal((await ownerItems())[0].notification,'pending');
      }
    }
    assert.equal((await runtime.sendShootingDelivery(send)).state,'accepted');
    assert.equal((await (await get(chen)).json()).delivery.state,state);
  }
  assert.deepEqual(pending.map(m=>m.recipient),['staff-chen','staff-chen','staff-chen']);
  assert.match(pending[2].text,/white-v2/);
  assert.match(pending[0].text,/white/);
  assert.equal((await runtime.sendShootingDelivery(send)).state,'empty');
  const status=staff=>fetch(origin+'/internal/studio-shooting/status',{method:'POST',
    headers:{authorization:'Bearer '+staff.repeat(43),'content-type':'application/json'},
    body:JSON.stringify({id})});
  assert.equal((await status('l')).status,404);
  assert.equal((await status('q')).status,404);
  assert.deepEqual(await (await status('s')).json(),{ok:true,id,state:'order_closed',shootingCompleted:true,orderId:approved.orderId,delivery:'delivered'});
  assert.deepEqual((await ownerItems()).map(d=>[d.color,d.version,d.notification]),[['白色',2,'accepted'],['黑色',1,'accepted']]);
  const third={color:'白色',version:3,path:'smb://fixture.example/studio/white-v3',confirmed:true};
  assert.equal((await deliver(third)).status,200);
  assert.equal((await runtime.sendShootingDelivery(async()=>{throw Error('DM timed out');})).state,'unknown');
  const [uncertain]=await ownerItems();
  assert.equal(uncertain.notification,'unknown');
  assert.equal(uncertain.retryId,undefined);
  assert.equal((await deliver({...third,retryId:randomUUID()})).status,409);
  assert.equal((await deliver(third)).status,200);
  assert.equal((await runtime.sendShootingDelivery(send)).state,'empty');
  assert.equal(pending.length,3);
  for(let i=0;i<31;i++){
    const added=await post(api+'/shooting-intake',{id:randomUUID(),sku:'PAGE-'+i,variants:[variant('白色')],
      desiredDate:'2026-10-13',note:'',attachmentIds:[]},{cookie:chen});
    assert.equal(added.status,202);
  }
  const page1=await (await list(queue)).json();
  assert.equal(page1.items.length,30);
  assert.ok(page1.nextCursor);
  const page2url=queue+'?'+new URLSearchParams({cursor:page1.nextCursor});
  assert.equal((await list(page2url,{cookie:chen})).status,401);
  assert.equal((await list(queue+'?cursor=bad')).status,400);
  const page2=await (await list(page2url)).json();
  assert.equal(page2.items.find(item=>item.id===id)?.state,'shooting_completed');
  assert.equal(page2.nextCursor,null);
  assert.equal(new Set([...page1.items,...page2.items].map(item=>item.id)).size,32);
});
