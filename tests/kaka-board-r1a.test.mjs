import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {publicFixture} from './support/public-board-fixture.mjs';
import {createHttpApp} from '../src/http-app.mjs';
import {createKakaBoardRuntime} from '../src/kaka-board-r1a.mjs';

test('JSO order scope, same-resource isolation, fresh facts, resumable Core binding and revoke',async()=>{
  const f=await publicFixture(), db=f.server.store.db;
  const orders=db.prepare(`SELECT DISTINCT r.id,r.name,s.resource_id FROM requests_v2 r
    JOIN schedule_item_tasks t ON t.task_id=r.id JOIN schedule_items s ON s.id=t.schedule_item_id
    WHERE s.schedule_status='confirmed' ORDER BY r.id LIMIT 2`).all();
  assert.equal(orders.length,2);assert.equal(orders[0].resource_id,orders[1].resource_id);
  const [a,b]=orders;
  const folder=await mkdtemp(join(tmpdir(),'jso-kaka-r1a-'));
  const filename=join(folder,'access.sqlite');
  const topics=new Map(), calls=[], receipts=new Map();
  const core={storageId:'fixture-core-A',
    async ensure(id,fence){await new Promise(r=>setImmediate(r));fence();if(!topics.has(id))topics.set(id,{id:'core:'+id,messages:[]});return topics.get(id).id;},
    history(id){return [...topics.values()].find(t=>t.id===id).messages;},
    async send(id,requestId,text,facts,fence){
      fence();calls.push({id,requestId,text,facts});const topic=[...topics.values()].find(t=>t.id===id);
      const reply='已核对：'+facts.orderName;
      topic.messages.push({role:'user',text},{id:'reply:'+requestId,role:'assistant',text:reply});
      receipts.set(id+':'+requestId,{state:'completed',text:reply});
    },
    receipt(id,requestId){return receipts.get(id+':'+requestId)??null;},

  };
  const server=f.server.server;await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  const allResources=db.prepare('SELECT resource_id FROM scheduling_resources').all().map(x=>x.resource_id);
  const options={filename,origin,orderDb:db,core,allowLoopback:true,authenticateOperator:req=>
    req.headers.authorization==='Bearer test-synthetic-operator'?{role:'administrator',resourceIds:allResources}:null};
  let runtime=createKakaBoardRuntime(options);
  function mount(){
    server.removeAllListeners('request');server.on('request',createHttpApp({store:f.server.store,publicBoardEnabled:true,kakaBoardRuntime:runtime}));
  }
  mount();
  const api='/api/v3/kaka/';
  const call=(suffix,{cookie,post,from=origin}={})=>fetch(origin+api+suffix,{headers:{
    ...(cookie&&{cookie}),...(post&&{origin:from,'content-type':'application/json'})},
    ...(post&&{method:'POST',body:JSON.stringify(post)})});
  const issue=(subject,orderId)=>runtime.issueVerifiedInvite({subject,orderId});
  const login=async invite=>{
    const res=await call('redeem',{post:{invite}});assert.equal(res.status,200);
    return res.headers.get('set-cookie').split(';')[0];
  };
  try{
    assert.equal((await fetch(origin+'/kaka-board')).status,200);
    assert.equal((await fetch(origin+'/kaka-board.js?v=r1a')).status,200);
    assert.equal((await call('facts')).status,401);
    assert.equal((await call('operator/issue',{post:{verifiedSubject:'operator-test-guest',orderId:a.id}})).status,403);
    const issued=await fetch(origin+api+'operator/issue',{method:'POST',headers:{origin,'content-type':'application/json',
      authorization:'Bearer test-synthetic-operator'},body:JSON.stringify({verifiedSubject:'operator-test-guest',orderId:a.id})});
    assert.equal(issued.status,201);
    assert.ok((await issued.json()).inviteUrl.startsWith(origin+'/kaka-board#invite='));
    const ia=issue('subject-a',a.id), ac=await login(ia), bc=await login(issue('subject-b',b.id));
    assert.equal((await call('redeem',{post:{invite:ia}})).status,401);
    assert.equal((await call('facts?order='+b.id,{cookie:ac})).status,400);
    const facts=(await (await call('facts',{cookie:ac})).json()).facts;
    assert.equal(facts.orderName,a.name);assert.ok(!JSON.stringify(facts).includes(b.name));
    assert.equal(calls.length,0,'quick facts do not call Core');
    assert.equal((await call('send',{cookie:ac,from:'https://foreign.invalid',post:{requestId:randomUUID(),text:'确认'}})).status,403);
    const iaa=await login(issue('subject-a',a.id));
    const m={requestId:randomUUID(),text:'我的订单几点拍？'};
    const sends=await Promise.all([call('send',{cookie:ac,post:m}),call('send',{cookie:iaa,post:m}),
      call('send',{cookie:iaa,post:{requestId:randomUUID(),text:'我还要准备什么？'}})]);
    assert.ok(sends.every(r=>r.status===202));
    assert.equal(topics.size,1);assert.equal(calls.length,2);
    assert.ok(calls.every(c=>c.facts.orderName===a.name&&c.facts.projectionRevision===facts.projectionRevision));
    assert.equal((await call('send',{cookie:ac,post:{...m,text:'内容改了'}})).status,409);
    assert.equal((await call('receipt/'+m.requestId,{cookie:bc})).status,404);
    assert.deepEqual((await (await call('history',{cookie:bc})).json()).messages,[]);
    const h=(await (await call('history',{cookie:ac})).json()).messages;
    assert.equal(h.length,4);
    runtime.close();runtime=createKakaBoardRuntime(options);mount();
    assert.equal((await (await call('history',{cookie:ac})).json()).messages.length,h.length);
    const newDevice=await login(issue('subject-a',a.id));
    assert.equal((await (await call('history',{cookie:newDevice})).json()).messages.length,h.length);
    runtime.close();runtime=createKakaBoardRuntime({...options,core:{...core,storageId:'fixture-replaced-core'}});mount();
    assert.equal((await call('history',{cookie:newDevice})).status,409);
    runtime.close();runtime=createKakaBoardRuntime(options);mount();
    const revised='SYNTHETIC Fresh order name';
    db.prepare('UPDATE requests_v2 SET name=? WHERE id=?').run(revised,a.id);
    assert.equal((await (await call('facts',{cookie:ac})).json()).facts.orderName,revised);
    assert.ok(runtime.revoke({subject:'subject-a',orderId:a.id}));
    for(const path of ['facts','history','receipt/'+m.requestId]){
      assert.equal((await call(path,{cookie:newDevice})).status,401,path);
    }
    assert.equal((await call('send',{cookie:ac,post:{requestId:randomUUID(),text:'再发一次'}})).status,401);
    assert.equal(calls.length,2);
    assert.equal((await fetch(origin+'/api/v3/public/board')).status,200);
    server.removeAllListeners('request');server.on('request',createHttpApp({store:f.server.store,publicBoardEnabled:true}));
    assert.equal((await call('facts',{cookie:bc})).status,404);
    assert.equal((await fetch(origin+'/kaka-board')).status,404);
    assert.equal((await fetch(origin+'/api/v3/public/board')).status,200);
  }finally{
    await new Promise(r=>server.close(r));runtime.close();f.close();await rm(folder,{recursive:true,force:true});
  }
});

import {kakaBoardConfigDigest,openKakaBoardFromEnv} from '../src/kaka-board-startup-r1.mjs';
test('formal order chat is opt-in, pinned to the right Core and requires private credentials',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'jso-order-chat-link-'));
 try {
  const business=join(dir,'business.sqlite');
  assert.equal(kakaBoardConfigDigest({}),null);
  const env={JSO_KAKA_BOARD_RUNTIME:'enabled',JSO_KAKA_BOARD_ORIGIN:'https://jso.synthetic.invalid',
   JSO_ORDER_CHAT_KEY:'A'.repeat(43),JSO_ORDER_CHAT_AUTH_KEY:'B'.repeat(43),JSO_ORDER_CHAT_CORE_ORIGIN:'http://127.0.0.1:8881',
   JSO_KAKA_CORE_STORAGE_ID:'core-A',JSO_KAKA_STATE_DB:join(dir,'access.sqlite')};
  assert.notEqual(kakaBoardConfigDigest(env),kakaBoardConfigDigest({...env,JSO_KAKA_CORE_STORAGE_ID:'core-B'}));
  assert.throws(()=>kakaBoardConfigDigest({...env,JSO_ORDER_CHAT_AUTH_KEY:env.JSO_ORDER_CHAT_KEY}),/PRIVATE_LINK/);
  assert.throws(()=>kakaBoardConfigDigest({...env,JSO_KAKA_BOARD_ORIGIN:'http://127.0.0.1:1234'}),/HTTPS/);
  assert.throws(()=>openKakaBoardFromEnv({...env,JSO_KAKA_STATE_DB:business},{databasePath:business,store:{db:{prepare:()=>({get:()=>true})}}}),/SEPARATE/);
 } finally { await rm(dir,{recursive:true,force:true}); }
});
