import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {createStudioCoordinationRuntime} from '../../src/studio-coordination-submit.mjs';
import {createTrustedPrincipal} from '../../src/authorization-v2.mjs';
import {fixture} from './agent-order-intake-fixture.mjs';
import {submission} from './first-launch-v3-fixture.mjs';

export const share='smb://isolated-company.invalid/photos';
export const abilities=['create','calendar','edit','reschedule_preview','progress','record_delivery'];
export const date='2026-10-12';
const calendarNow='2026-10-11T17:00:00Z';
export async function fixtureItem3(t){
  let linkedId,applicantView;
  const seed=await fixture(t,undefined,{calendarNow,studio:async f=>{
    const owner=createTrustedPrincipal({subjectId:'Jenn',role:'administrator',resourceIds:[f.resourceId]}).principal;
    const token='synthetic-admin-fixture-only';
    let runtime,origin;
    const listener=createServer(async(req,res)=>{
      if(!await runtime.handle(req,res,new URL(req.url,origin),{
        authenticateOwner:()=>req.headers.authorization===token?owner:null,
        isCurrentOwner:p=>p===owner,
        createOrder:async({command})=>(await f.call('/api/v3/business/requests',command)).body
      }))res.writeHead(404).end();
    }).listen(0,'127.0.0.1');
    await once(listener,'listening');
    origin='http://127.0.0.1:'+listener.address().port;
    runtime=createStudioCoordinationRuntime({origin,filename:':memory:',orderDb:f.server.store.db,allowLoopback:true,
      authorityKey:'synthetic-isolated-jso'.padEnd(43,'z'),core:{submit:()=>assert.fail('must not dispatch external Work'),receipt:()=>null},
      shootingIntake:{writeAdmission:()=>true,enableReview:true,ownerSubjectId:'Jenn',
        delivery:{shareRoots:[share],recipientFor:()=> 'synthetic-applicant-only'}}});
    t.after(async()=>{await new Promise(resolve=>{listener.close(resolve);listener.closeAllConnections();});runtime.close();});
    const post=(path,obj,headers={})=>fetch(origin+path,{method:'POST',headers:{origin,'content-type':'application/json',...headers},
      body:JSON.stringify(obj)});
    const actor=await post('/api/v3/studio-coordination/redeem',{code:runtime.issueVerifiedInvite({subject:'synthetic-applicant',label:'Fixture'})});
    const cookie=actor.headers.get('set-cookie').split(';')[0];
    const id=randomUUID(),sku='SYN-FORMAL-INTAKE';
    const variants=['白色','黑色'].map(color=>({color,shots:['细节图'],sample:'ready',sampleEta:null}));
    const submitted=await post('/api/v3/studio-coordination/shooting-intake',{id,sku,variants,desiredDate:date,note:'synthetic',attachmentIds:[]},{cookie});
    assert.equal(submitted.status,202);
    const revision=(await f.state()).revisions;
    const response=await post('/api/v3/business/shooting-intake/'+id+'/approve',{
      confirmed:true,expectedScheduleRevision:revision.scheduleRevision,expectedProjectionRevision:revision.projectionRevision,
      submission:submission(1)
    },{authorization:token});
    const accepted=await response.json();
    assert.equal(accepted.state,'approved',JSON.stringify(accepted));
    linkedId=accepted.orderId;
    applicantView=async()=>{
      const response=await fetch(origin+'/api/v3/studio-coordination/shooting-intake?id='+id,{headers:{cookie}});
      assert.equal(response.status,200);
      return response.json();
    };
    return {agentDelivery:runtime.agentDelivery,sendNext:runtime.sendShootingDelivery};
  }});
  await seed.provision({capabilities:abilities});
  const created=await seed.call(seed.input);
  assert.equal(created.body.state,'created');
  const standaloneId=created.body.requestId;
  for(const [i,id] of [linkedId,standaloneId].entries()){
    const r=(await seed.state()).revisions;
    await seed.ok('/api/v3/business/requests/'+id+'/duration',{
      operationId:'SYN-ITEM3-DURATION-'+i,requestId:id,expectedScheduleRevision:r.scheduleRevision,
      expectedProjectionRevision:r.projectionRevision,durationMinutes:30});
  }
  const proposed=await seed.ok('/api/v3/business/proposals',{operationId:'SYN-ITEM3-PLAN',
    planningWindowStart:date+'T00:00:00.000Z',planningWindowEnd:date+'T16:00:00.000Z',resourceScope:[seed.resourceId]});
  const items=JSON.parse(proposed.proposal.proposedItemsJson);
  assert.equal(items.length,2,proposed.proposal.diagnosticsJson);
  assert.ok(items.every(x=>typeof x.proposalItemId==='string'),JSON.stringify(items));
  await seed.ok('/api/v3/proposals/'+proposed.proposal.proposalId+'/decisions',{
    decisionId:'SYN-ITEM3-APPROVE',proposalId:proposed.proposal.proposalId,decisionType:'accept',decisionNote:null,reasonCode:null,selectedProposalItemIds:items.map(x=>x.proposalItemId)
  });
  const state=await seed.state();
  const target=state.sessions.find(s=>s.requestIds.includes(linkedId));
  const reschedule=state.sessions.find(s=>s.requestIds.includes(standaloneId));
  assert.ok(target&&reschedule);
  const complete=async()=>{
    seed.setTime(target.plannedStart);
    await seed.ok('/api/v3/business/run-events',{eventId:'SYN-ITEM3-START',runId:'SYN-ITEM3-RUN',scheduleItemId:target.id,eventType:'start',expectedRunRevision:0});
    seed.setTime(target.plannedEnd);
    await seed.ok('/api/v3/business/run-events',{eventId:'SYN-ITEM3-COMPLETE',runId:'SYN-ITEM3-RUN',scheduleItemId:target.id,eventType:'complete',expectedRunRevision:1});
    assert.equal((await applicantView()).state,'shooting_completed');
  };
  return {...seed,linkedId,standaloneId,target,reschedule,complete,applicantView,sku:'SYN-FORMAL-INTAKE'};
}
