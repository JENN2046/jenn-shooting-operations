import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {once} from 'node:events';
import {createApplyRunEvent} from './src/run-event-use-case-v2.mjs';
import {createSqliteRunEventStore} from './src/sqlite-run-event-store-v2.mjs';
import {launch,createOrder,submission} from './tests/support/first-launch-v3-fixture.mjs';
const f=await launch({publicBoard:true});
try {
 const fixtureServer=f.server.server; fixtureServer.listen(0,'127.0.0.1');await once(fixtureServer,'listening');
 let cap;
 try {
   const u=await fetch('http://127.0.0.1:'+fixtureServer.address().port+'/api/v3/business/references?operationId=SYNTHETIC-ORDER-0',{method:'POST',headers:{authorization:'Bearer '+'a'.repeat(40),'content-type':'image/png','x-file-name':encodeURIComponent('小帽轮廓示意.png')},body:await readFile(new URL('./synthetic-cap.png',import.meta.url))});
   if(u.status!==201)throw Error('SYNTHETIC_REFERENCE_UPLOAD '+u.status+' '+await u.text());
   const asset=(await u.json()).upload;
   const u2=await fetch('http://127.0.0.1:'+fixtureServer.address().port+'/api/v3/business/references?operationId=SYNTHETIC-ORDER-0',{method:'POST',headers:{authorization:'Bearer '+'a'.repeat(40),'content-type':'image/png','x-file-name':encodeURIComponent('帽檐走线示意.png')},body:await readFile(new URL('./synthetic-cap-stitch.png',import.meta.url))});
   if(u2.status!==201)throw Error('SYNTHETIC_REFERENCE_UPLOAD_SECOND '+u2.status+' '+await u2.text());
   const asset2=(await u2.json()).upload,rev=(await f.state()).revisions;
   const cr=await fetch('http://127.0.0.1:'+fixtureServer.address().port+'/api/v3/business/requests',{method:'POST',headers:{authorization:'Bearer '+'a'.repeat(40),'content-type':'application/json'},body:JSON.stringify({submission:{...submission(0),name:'试拍 · 骑行小帽',coreBriefSummary:'正侧轮廓、帽檐走线和侧标。',note:'左前侧逆光，保留帽檐走线与布纹。',uploadIds:[asset.id,asset2.id]},expectedScheduleRevision:rev.scheduleRevision,expectedProjectionRevision:rev.projectionRevision})});
   if(!cr.ok)throw Error('SYNTHETIC_ORDER '+cr.status+' '+await cr.text());
   cap=await cr.json();
 } finally {fixtureServer.unref();}
 const {result:box}=await createOrder(f,1,{name:'试拍 · 皮革收纳盒',coreBriefSummary:'正面和开盖细节。'});
 for(const [i,id] of [cap.requestId,box.requestId].entries()){
  const r=(await f.state()).revisions;
  await f.ok('/api/v3/business/requests/'+id+'/duration',{operationId:'REBUILT-DURATION-'+i,requestId:id,expectedScheduleRevision:r.scheduleRevision,expectedProjectionRevision:r.projectionRevision,durationMinutes:30});
 }
 const g=await f.ok('/api/v3/business/proposals',{operationId:'REBUILT-PROPOSAL',planningWindowStart:'2026-10-12T00:00:00.000Z',planningWindowEnd:'2026-10-12T12:00:00.000Z',resourceScope:[f.resourceId]});
 const ids=JSON.parse(g.proposal.proposedItemsJson).map(i=>i.proposalItemId);
 if(ids.length!==2)throw Error('SEED_EXPECTS_TWO_SCHEDULED');
 await f.ok('/api/v3/proposals/'+g.proposal.proposalId+'/decisions',{decisionId:'REBUILT-ACCEPT',proposalId:g.proposal.proposalId,decisionType:'accept',selectedProposalItemIds:ids,decisionNote:null,reasonCode:null});
 await createOrder(f,2,{name:'试拍 · 棉布包',sampleStatus:'inTransit',coreBriefSummary:'手提和侧面各一张，待样品到店。'});

 // A native synthetic blocked event makes the conditional badge visible in the demo.
 const previewScene=(await f.state()).sessions.find(v=>v.status==='confirmed'&&v.requestNames.includes('试拍 · 骑行小帽'));
 if(!previewScene)throw Error('SYNTHETIC_SCENE_REQUIRED');
 f.setTime(previewScene.plannedStart);
 await f.ok('/api/v3/business/run-events',{eventId:'SYNTHETIC-BLOCK-DEMO-START',runId:'SYNTHETIC-BLOCK-DEMO',scheduleItemId:previewScene.id,eventType:'start',expectedRunRevision:0});
 const previewNow=new Date(Date.parse(previewScene.plannedStart)+180000).toISOString();
 f.setTime(previewNow);
 const apply=createApplyRunEvent({store:createSqliteRunEventStore({db:f.server.store.db,businessTimeZone:'Asia/Shanghai'}),clock:()=>new Date(previewNow),eventTimePolicy:()=>({ok:true}),auditRole:'administrator',notifications:'disabled'});
 const seeded=apply({eventId:'SYNTHETIC-BLOCK-DEMO-PAUSE',runId:'SYNTHETIC-BLOCK-DEMO',scheduleItemId:previewScene.id,eventType:'block',expectedRunRevision:1,occurredAt:previewNow,deviceId:'SYNTHETIC-STUDIO',actorId:'Jenn',reasonCode:'sampleWaiting',note:null});
 if(!seeded.ok)throw Error('SYNTHETIC_BLOCK_DEMO_FAILED '+JSON.stringify(seeded));
 const {createHttpApp}=await import(pathToFileURL(join(f.app,'src/http-app.mjs')));
 const {createSchedulingV2Application}=await import(pathToFileURL(join(f.app,'src/server.mjs')));
 const {createBusinessRuntimeOptionsFromEnv}=await import(pathToFileURL(join(f.app,'src/business-runtime-auth-v1.mjs')));
 const clock=()=>new Date(previewNow);
 const {createBrowserSessionOptionsFromEnv}=await import(pathToFileURL(join(f.app,'src/browser-session-v1.mjs')));
 const {createOwnerFieldV1}=await import(pathToFileURL(join(f.app,'src/owner-field-v1.mjs')));
 const base='127.0.0.1:42827',loopOrigin='http://'+base,privateOrigin='https://'+base;
 const env={...process.env,JSO_BROWSER_SESSION_RUNTIME:'enabled',JSO_BROWSER_ORIGIN:privateOrigin};
 const runtime=createBrowserSessionOptionsFromEnv(env).browserSessionRuntime;
 const bearer=createBusinessRuntimeOptionsFromEnv(env).schedulingAuthenticate;
 const scheduling=createSchedulingV2Application({store:f.server.store,authenticate:r=>runtime.hasCookie(r)?runtime.authenticate(r):bearer(r),clock});
 const app=createHttpApp({store:f.server.store,scheduling,publicBoardEnabled:true,browserSessionRuntime:runtime,ownerField:createOwnerFieldV1({store:f.server.store,runtime,clock})});
 const server=createServer(async (req,res)=> {
  if(req.headers.host!=='127.0.0.1:'+server.address().port){res.writeHead(403).end();return;}
  // Fixture is bound to loopback only and contains exclusively synthetic identities and data.
  if(req.headers.origin===loopOrigin)req.headers.origin=privateOrigin;
  try{await app(req,res);}catch(err){console.error(err.message);if(!res.headersSent)res.writeHead(500);res.end();}
 });
 server.listen(42827,'127.0.0.1');await once(server,'listening');console.log('PREVIEW '+server.address().port);
 const stop=()=>server.close(()=>fixtureServer.close(()=>{f.close();process.exit(0);}));
 const timer=setTimeout(stop,2*60*60*1000);timer.unref();process.once('SIGTERM',stop);process.once('SIGINT',stop);
}catch(e){f.close();throw e;}
