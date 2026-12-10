import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {createHttpApp} from '../src/http-app.mjs';
import {createStudioCoordinationRuntime,createStudioCoordinationCoreClient} from '../src/studio-coordination-submit.mjs';
import {publicFixture} from './support/public-board-fixture.mjs';

test('colleague enrollment, consent, original-receipt-only recovery and default-off feature gate',async()=>{
  const f=await publicFixture(),store=f.server.store;
  const now=Date.parse('2026-10-12T07:00:00+08:00');
  let clock=now,sends=0,ready=false,app;
  const server=createServer((req,res)=>app(req,res));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  const auth='X'.repeat(43);
  const runtime=createStudioCoordinationRuntime({origin,filename:':memory:',orderDb:store.db,authorityKey:auth,
    allowLoopback:true,clock:()=>clock,core:{submit:async()=>{sends++;throw Error('simulated unknown');},
      receipt:async()=>ready?{state:'completed',reply:'private text',topic:'private topic'}:null}});
  const mount=on=>{app=createHttpApp({store,publicBoardEnabled:true,studioCoordinationEnabled:on,studioCoordinationRuntime:runtime,studioClock:()=>clock});};
  const raw=(segment,b,headers={},prefix='/api/v3/studio-coordination/')=>fetch(origin+prefix+segment,{
    headers:{...(b&&{origin,'content-type':'application/json'}),...headers},...(b&&{method:'POST',body:JSON.stringify(b)})
  });
  const redeem=async code=>(await raw('redeem',{code})).headers.get('set-cookie')?.split(';')[0];
  const request={requestId:randomUUID(),confirmed:true,kind:'insert',orderId:null,date:'2026-10-12',
    startsAt:'2026-10-12T02:00:00.000Z',duration:25,urgency:'urgent',reason:'补镜头'};
  try{
    mount(false);
    assert.equal((await raw('colleague')).status,404);
    mount(true);
    const expired=runtime.issueVerifiedInvite({subject:'expired',label:'过期'});
    clock+=16*60000;
    assert.equal((await raw('redeem',{code:expired})).status,401);
    clock=now;
    const code=runtime.issueVerifiedInvite({subject:'alice',label:'同事甲'});
    const cookie=await redeem(code);
    const bob=await redeem(runtime.issueVerifiedInvite({subject:'bob',label:'同事乙'}));
    assert.ok(cookie&&bob);
    assert.equal((await raw('redeem',{code})).status,401);
    assert.equal((await raw('matter',request)).status,401);
    assert.equal((await raw('matter',{...request,confirmed:false},{cookie})).status,400);
    assert.equal((await raw('matter',{...request,subject:'bob'},{cookie})).status,400);
    assert.equal((await raw('matter',{...request,orderId:'unverified'},{cookie})).status,404);
    const receipt=await raw('matter',request,{cookie});
    assert.equal(receipt.status,202);
    assert.equal((await receipt.json()).state,'delivery_unknown');
    assert.equal((await raw('matter?id='+request.requestId,null,{cookie:bob})).status,404);
    assert.equal((await raw('matter',request,{cookie:bob})).status,404);
    assert.equal((await raw('matter',{...request,reason:'不同确认'},{cookie})).status,409);
    assert.equal((await raw('authorize',{requestId:request.requestId},{origin,authorization:'Bearer '+auth},'/internal/studio-coordination/')).status,404);
    const check=()=>raw('authorize',{requestId:request.requestId},{origin:'',authorization:'Bearer '+auth},'/internal/studio-coordination/');
    assert.equal((await check()).status,404); // An Origin header, even empty, must be absent on server traffic.
    const authorize=()=>fetch(origin+'/internal/studio-coordination/authorize',{
      method:'POST',headers:{authorization:'Bearer '+auth,'content-type':'application/json'},body:JSON.stringify({requestId:request.requestId})});
    const authorized=await authorize();
    assert.equal(authorized.status,200);
    const {facts}=await authorized.json();
    assert.equal(facts.startsAt,'2026-10-12T10:00:00.000+08:00');
    assert.equal(facts.timeZone,'Asia/Shanghai');
    assert.equal(facts.displayTimeZone,'北京时间 UTC+08:00');
    assert.equal(Date.parse(facts.startsAt),Date.parse(request.startsAt));
    assert.ok(facts.planning.suggestedWindows.length>0);
    for(const {start,end} of facts.planning.suggestedWindows){
      assert.match(start,/\+08:00$/);assert.match(end,/\+08:00$/);
      assert.equal(Date.parse(end)-Date.parse(start),request.duration*60_000);
    }
    const cardPath='matter?id='+request.requestId+'&view=card';
    assert.deepEqual(await (await raw(cardPath,null,{cookie})).json(),{
      ok:true,id:request.requestId,state:'intake_recorded',request:{
        kind:request.kind,startsAt:request.startsAt,duration:request.duration,urgency:request.urgency}});
    assert.equal((await raw('matter?id='+randomUUID()+'&view=card',null,{cookie})).status,404);
    ready=true;
    const read=await raw('matter',request,{cookie});
    assert.deepEqual(await read.json(),{ok:true,id:request.requestId,state:'analyzed'});
    const card=await raw(cardPath,null,{cookie});
    assert.deepEqual(await card.json(),{ok:true,id:request.requestId,state:'analyzed',request:{
      kind:request.kind,startsAt:request.startsAt,duration:request.duration,urgency:request.urgency}});
    assert.equal((await raw(cardPath)).status,401);
    assert.equal((await raw(cardPath,null,{cookie:bob})).status,404);
    assert.equal((await raw(cardPath+'&extra=yes',null,{cookie})).status,400);
    assert.equal(sends,1);
    const mine='matters';
    assert.equal((await raw(mine)).status,401);
    assert.deepEqual(await (await raw(mine,null,{cookie:bob})).json(),{ok:true,items:[],next:null});
    const readMine=await raw(mine,null,{cookie});
    assert.equal(readMine.headers.get('cache-control'),'no-store');
    assert.deepEqual(await readMine.json(),{ok:true,items:[{id:request.requestId,kind:request.kind,
      startsAt:request.startsAt,duration:request.duration,urgency:request.urgency}],next:null});
    assert.equal((await raw(mine+'?before='+request.requestId,null,{cookie:bob})).status,404);
    assert.equal((await raw(mine+'?subject=alice',null,{cookie:bob})).status,400);
    assert.equal((await raw(mine+'?before=&before=',null,{cookie})).status,400);
    for(let i=0;i<20;i++)assert.equal((await raw('matter',{...request,requestId:randomUUID()},{cookie})).status,202);
    const first=await (await raw(mine,null,{cookie})).json();
    assert.equal(first.items.length,20);
    assert.equal(first.items.at(-1).id,first.next);
    const second=await (await raw(mine+'?before='+first.next,null,{cookie})).json();
    assert.equal(second.items.length,1);
    assert.equal(second.next,null);
    assert.equal(new Set([...first.items,...second.items].map(x=>x.id)).size,21);
    assert.ok(runtime.revoke('alice'));
    assert.equal((await authorize()).status,403);
    assert.equal((await raw('matter?id='+request.requestId,null,{cookie})).status,401);
    assert.equal((await raw(mine,null,{cookie})).status,401);
  }finally{
    server.closeAllConnections();await new Promise(r=>server.close(r));runtime.close();f.close();
  }
});

test('closed readback client reads original empty and completed receipts without a submit',async t=>{
 const requestId=randomUUID(),credential='T'.repeat(43),storageId='synthetic-core-storage';
 let completed=false;
 const seen=[];
 const server=createServer(async(req,res)=>{
   const chunks=[];
   for await(const chunk of req)chunks.push(chunk);
   seen.push({path:req.url,method:req.method,authorization:req.headers.authorization,
     storageId:req.headers['x-vcp-core-storage-id'],body:JSON.parse(Buffer.concat(chunks))});
   const state=completed?{state:'completed'}:null;
   const body=req.url.endsWith('/receipt')?{receipt:state}:
     {review:state&&{...state,advice:'Synthetic coordination advice'}};
   res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(body));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const origin='http://127.0.0.1:'+server.address().port;
 const client=createStudioCoordinationCoreClient({origin,credential,storageId});
 assert.equal(await client.receipt(requestId),null);
 assert.equal(await client.review(requestId),null);
 completed=true;
 assert.deepEqual(await client.receipt(requestId),{state:'completed'});
 assert.deepEqual(await client.review(requestId),{state:'completed',advice:'Synthetic coordination advice'});
 assert.deepEqual(seen,['receipt','review','receipt','review'].map(action=>({
   path:'/internal/core/studio-coordination/'+action,method:'POST',authorization:'Bearer '+credential,
   storageId,body:{requestId}
 })));
});
