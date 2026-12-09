import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {createTrustedPrincipal} from '../src/authorization-v2.mjs';
import {createHttpApp} from '../src/http-app.mjs';
import {createSchedulingV2Application} from '../src/server.mjs';
import {createStudioCoordinationRuntime} from '../src/studio-coordination-submit.mjs';
import {publicFixture} from './support/public-board-fixture.mjs';
import {createOrder} from './support/first-launch-v3-fixture.mjs';

const begin='2026-10-13T02:00:00.000Z';
const later='2026-10-14T02:00:00.000Z';
const assetOrder='SELECT id FROM requests_v2 WHERE sku=?';
const applicant='/api/v3/studio-coordination/';
const owner='/api/v3/business/studio-coordination/';
const principal=(subjectId,role,resourceIds)=>createTrustedPrincipal({subjectId,role,resourceIds}).principal;
const ownerUser=principal('Jenn','administrator',['Jenn']);
const schedulerUser=principal('scheduler','scheduler',['Jenn']);
const otherUser=principal('elsewhere','administrator',['OTHER']);
test('JSO human confirmation adopts exactly one eligible order or move, and stale/unknown never replay',async()=>{
  const f=await publicFixture(),store=f.server.store,db=store.db;
  const now=Date.parse('2026-10-12T07:30:00+08:00');
  const prepared=db.prepare(assetOrder).get('HIDDEN-PENDING').id;
  const rev=()=>db.prepare('SELECT schedule_revision,projection_revision FROM revision_counters WHERE id=1').get();
  const init=rev();
  await f.ok('/api/v3/business/requests/'+prepared+'/duration',{operationId:'STUDIO-C-TEST-DURATION',requestId:prepared,
    expectedScheduleRevision:init.schedule_revision,expectedProjectionRevision:init.projection_revision,durationMinutes:25});
  const scheduled=()=>db.prepare(`SELECT s.id,s.planned_start,s.planned_end,t.task_id FROM schedule_items s
    JOIN schedule_item_tasks t ON t.schedule_item_id=s.id WHERE s.schedule_status<>'cancelled' ORDER BY s.id`).all();
  const baseline=scheduled(),moving=baseline[0],different=baseline[1];
  const intents=new Set();let advised=true,allowOrder=true;
  const core={submit:async id=>{intents.add(id);},receipt:async id=>intents.has(id)?{state:'completed'}:null,
    review:async id=>intents.has(id)&&advised?{state:'completed',advice:'Kaka 内部建议；不要公开。'}:null};
  const auth=req=>({'Bearer owner-only':ownerUser,'Bearer scheduler-only':schedulerUser,'Bearer other-only':otherUser})[req.headers.authorization];
  const scheduling=createSchedulingV2Application({store,authenticate:auth,clock:()=>new Date(now)});
  let app;
  const server=createServer((req,res)=>{
    if(req.headers['x-fixture-lose-reply']==='yes'){
      const writeHead=res.writeHead.bind(res);res.writeHead=(...args)=>{writeHead(...args);return res;};
      res.end=()=>{res.destroy();return res;};
    }
    return app(req,res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const runtime=createStudioCoordinationRuntime({filename:':memory:',origin,orderDb:db,core,
    authorityKey:'S'.repeat(43),allowLoopback:true,enableDecisions:true,clock:()=>now,
    mayUseOrder:(subject,id)=>allowOrder&&subject==='alice'&&id===moving.task_id});
  let unknownBeforeReceipt=false,unknownCalls=0;
  const agentService={...scheduling.agentService,reschedule(args){
    if(unknownBeforeReceipt){unknownCalls++;throw Error('synthetic interrupted execution before receipt');}
    return scheduling.agentService.reschedule(args);
  }};
  app=createHttpApp({store,scheduling:{...scheduling,agentService},publicBoardEnabled:true,studioCoordinationEnabled:true,studioCoordinationRuntime:runtime});
  async function request(root,path,value,headers={}){
    const res=await fetch(origin+root+path,{headers:{...(value&&{origin,'content-type':'application/json'}),...headers},
      ...(value&&{method:'POST',body:JSON.stringify(value)})});
    return {status:res.status,data:await res.json(),cookie:res.headers.get('set-cookie')?.split(';')[0]};
  }
  const admin=(path,body,headers={})=>request(owner,path,body,{authorization:'Bearer owner-only',...headers});
  const inv=subject=>runtime.issueVerifiedInvite({subject,label:subject==='alice'?'同事甲':'同事乙'});
  const a=await request(applicant,'redeem',{code:inv('alice')}), b=await request(applicant,'redeem',{code:inv('bob')});
  const alice=(path,value)=>request(applicant,path,value,{cookie:a.cookie});
  const confirm=(matterId,version,extra)=>admin('confirm/'+matterId,{version,confirmed:true},extra);
  const preview=(matterId,orderId,startsAt)=>admin('preview/'+matterId,{orderId,startsAt});
  const payload=(extra={})=>({requestId:randomUUID(),confirmed:true,kind:'insert',orderId:null,date:'2026-10-13',
    startsAt:begin,duration:30,urgency:'urgent',reason:'合成请求',...extra});
  try{
    const movingMatter=payload({kind:'move',orderId:moving.task_id});
    assert.equal((await alice('matter',movingMatter)).status,202);
    assert.equal((await request(owner,'queue',null,{cookie:a.cookie})).status,401);
    assert.equal((await request(owner,'queue',null,{authorization:'Bearer scheduler-only'})).status,403);
    assert.equal((await request(owner,'queue',null,{authorization:'Bearer other-only'})).status,403);
    assert.equal((await admin('queue')).data.matters.length,1);
    assert.equal((await admin('review/'+movingMatter.requestId)).data.advice,'Kaka 内部建议；不要公开。');
    assert.doesNotMatch(JSON.stringify((await alice('matter?id='+movingMatter.requestId)).data),/Kaka 内部|advice/);
    advised=false;
    assert.equal((await preview(movingMatter.requestId,moving.task_id,begin)).data.code,'STUDIO_KAKA_NOT_READY');
    advised=true;
    const first=await preview(movingMatter.requestId,moving.task_id,begin);
    assert.equal(first.status,200,JSON.stringify(first));
    assert.deepEqual(scheduled(),baseline);
    const v=first.data.preview.version;
    assert.equal((await admin('confirm/'+movingMatter.requestId,{version:v,confirmed:false})).status,400);
    assert.equal((await confirm(movingMatter.requestId,v,{origin:'https://other.test'})).status,403);
    const n=rev(),config=db.prepare('SELECT config_digest FROM scheduling_config_versions WHERE config_version=(SELECT config_version FROM scheduling_active_config WHERE id=1)').get();
    await f.ok('/api/v3/business/schedule-items/'+different.id+'/reschedule',{
      operationId:'STUDIO-OTHER-WRITE',scheduleItemId:different.id,resourceId:'Jenn',plannedStart:later,
      plannedEnd:new Date(Date.parse(later)+Date.parse(different.planned_end)-Date.parse(different.planned_start)).toISOString(),
      expectedScheduleRevision:n.schedule_revision,expectedProjectionRevision:n.projection_revision,configDigest:config.config_digest});
    const afterElsewhere=rev();
    assert.equal((await confirm(movingMatter.requestId,v)).data.code,'STUDIO_PREVIEW_CHANGED');
    assert.deepEqual(rev(),afterElsewhere);
    const fresh=await preview(movingMatter.requestId,moving.task_id,begin);
    assert.equal(fresh.status,200,JSON.stringify(fresh));
    assert.notEqual(fresh.data.preview.version,v);
    assert.equal((await confirm(movingMatter.requestId,v)).status,409);
    await assert.rejects(confirm(movingMatter.requestId,fresh.data.preview.version,{'x-fixture-lose-reply':'yes'}));
    const recorded=(await admin('review/'+movingMatter.requestId)).data;
    assert.equal(recorded.state,'applied',JSON.stringify(recorded));
    assert.equal(recorded.decision.start,begin);
    assert.equal((await confirm(movingMatter.requestId,fresh.data.preview.version)).data.state,'applied');
    assert.equal(rev().schedule_revision,afterElsewhere.schedule_revision+1);
    assert.equal(db.prepare("SELECT count(*) n FROM schedule_reschedule_operations WHERE operation_id LIKE 'STUDIO-C-%'").get().n,1);
    const own=(await alice('matter?id='+movingMatter.requestId)).data;
    assert.deepEqual(own,{ok:true,id:movingMatter.requestId,state:'applied',decision:recorded.decision});
    assert.equal((await request(applicant,'matter?id='+movingMatter.requestId,null,{cookie:b.cookie})).status,404);

    const {result:another}=await createOrder(f,0,{operationId:'STUDIO-C-OTHER-READY',sku:'TEST-STUDIO-OTHER',name:'不应连带采用的另一单'});
    const future=rev();
    await f.ok('/api/v3/business/requests/'+another.requestId+'/duration',{operationId:'STUDIO-C-OTHER-DURATION',
      requestId:another.requestId,expectedScheduleRevision:future.schedule_revision,expectedProjectionRevision:future.projection_revision,durationMinutes:25});
    const insertMatter=payload({startsAt:'2026-10-13T06:00:00.000Z'});
    await alice('matter',insertMatter);
    const beforeInsert=rev(), priorRows=scheduled();
    const candidate=await preview(insertMatter.requestId,prepared,insertMatter.startsAt);
    assert.equal(candidate.status,200,JSON.stringify(candidate));
    assert.deepEqual(scheduled(),priorRows);
    const done=await confirm(insertMatter.requestId,candidate.data.preview.version);
    assert.equal(done.data.state,'applied',JSON.stringify(done));
    assert.equal(scheduled().length,priorRows.length+1);
    assert.equal(scheduled().filter(row=>row.task_id===prepared).length,1);
    assert.equal(scheduled().filter(row=>row.task_id===another.requestId).length,0);
    const accepted=db.prepare("SELECT receipt_json FROM scheduling_proposal_decisions WHERE decision_id LIKE 'STUDIO-C-%'").get();
    assert.equal(JSON.parse(accepted.receipt_json).decisionType,'partiallyAccept');
    assert.equal(rev().schedule_revision,beforeInsert.schedule_revision+1);

    const revoked=payload({kind:'move',orderId:moving.task_id,startsAt:'2026-10-13T07:00:00.000Z'});
    await alice('matter',revoked);
    const projected=await preview(revoked.requestId,moving.task_id,revoked.startsAt);
    assert.equal(projected.status,200,JSON.stringify(projected));
    const beforeRevoke=rev();allowOrder=false;
    assert.equal((await confirm(revoked.requestId,projected.data.preview.version)).data.code,'STUDIO_REQUEST_NO_LONGER_VALID');
    assert.deepEqual(rev(),beforeRevoke);allowOrder=true;

    if(process.env.JSO_PLAYWRIGHT_MODULE){
      const {result:newOrder}=await createOrder(f,0,{operationId:'STUDIO-C-BROWSER-ORDER',sku:'TEST-STUDIO-INSERT',name:'协调浏览器待排工单'});
      const browserRev=rev();
      await f.ok('/api/v3/business/requests/'+newOrder.requestId+'/duration',{operationId:'STUDIO-C-BROWSER-DURATION',
        requestId:newOrder.requestId,expectedScheduleRevision:browserRev.schedule_revision,expectedProjectionRevision:browserRev.projection_revision,durationMinutes:30});
      const {chromium}=await import(pathToFileURL(process.env.JSO_PLAYWRIGHT_MODULE).href);
      const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',args:['--no-sandbox']});
      try{
        for(const viewport of [{width:1920,height:1080},{width:394,height:734}]){
          const chrome=await browser.newContext({viewport});
          const page=await chrome.newPage(),errors=[];
          page.on('pageerror',e=>errors.push(e.message));
          const insertion=viewport.width===1920;
          const newStart=insertion?'2026-10-15T02:00:00.000Z':'2026-10-16T02:00:00.000Z';
          const m=payload({kind:insertion?'insert':'move',orderId:insertion?null:moving.task_id,date:newStart.slice(0,10),startsAt:newStart});
          const publicBrowser=await browser.newContext({viewport});
          await publicBrowser.addCookies([{name:a.cookie.split('=')[0],value:a.cookie.split('=')[1],domain:'127.0.0.1',path:'/api/v3/studio-coordination',httpOnly:true,sameSite:'Strict'}]);
          const boardPage=await publicBrowser.newPage();
          const panel=boardPage.locator('#studio-panel');
          await boardPage.goto(origin+'/board');
          assert.equal(await boardPage.locator('#owner-night-sky').count(),0);
          await panel.getByRole('button',{name:'申请插单或改期'}).click();
          await panel.getByLabel('事项').selectOption(m.kind);
          if(m.orderId)await panel.getByLabel('关联工单编号（新需求可留空）').fill(m.orderId);
          await panel.getByLabel('希望开始（北京时间）').fill(new Date(Date.parse(newStart)+8*3600000).toISOString().slice(0,16));
          await panel.getByLabel('需要几分钟').fill(String(m.duration));
          await panel.getByLabel('优先程度').selectOption(m.urgency);
          await panel.getByLabel('为什么需要调整').fill(m.reason);
          await panel.getByRole('button',{name:'核对申请'}).click();
          let postCount=0,delivered;
          const sent=insertion?boardPage.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/studio-coordination/matter')&&r.status()===202):null;
          if(!insertion)await boardPage.route('**/api/v3/studio-coordination/matter',async route=>{
            if(route.request().method()!=='POST')return route.continue();
            postCount++;
            const original=await route.fetch();
            assert.equal(original.status(),202);
            delivered=await original.json();
            await route.abort('connectionreset');
          });
          await panel.getByRole('button',{name:'确认提交协调'}).click();
          if(insertion){
            m.requestId=(await (await sent).json()).id;
            await panel.getByText('等待工作室确认',{exact:true}).waitFor();
          }else{
            await panel.getByText('回执待核对',{exact:true}).waitFor();
            assert.equal(await panel.getByRole('button',{name:'另发一笔申请'}).isVisible(),false);
            m.requestId=delivered.id;
          }
          assert.equal(await panel.locator('.studio-discovery').isVisible(),false);
          await boardPage.reload();
          await panel.getByText('等待工作室确认',{exact:true}).waitFor();
          if(!insertion)assert.equal(postCount,1);
          assert.match(await panel.locator('.studio-receipt-context').textContent(),/30 分钟[\s\S]*期望/);
          assert.equal(await panel.locator('.studio-status').isVisible(),false);
          const capture=process.env.JSO_UX_EVIDENCE_DIR;
          if(capture&&!insertion)await panel.screenshot({path:join(capture,'手机-刷新后恢复.png'),animations:'disabled'});
          await page.goto(origin+'/manage');
          await page.getByLabel('管理访问令牌').fill('owner-only');
          await page.getByRole('button',{name:'连接工作台'}).click();
          const ownerSky=page.locator('#owner-night-sky');
          await ownerSky.waitFor();
          assert.equal(await ownerSky.getAttribute('aria-hidden'),'true');
          await page.getByRole('button',{name:'查看协调申请'}).click();
          await page.locator('#studio-owner-queue button').first().click();
          const internal=page.locator('#studio-owner-detail').getByText('Kaka 内部建议；不要公开。');
          assert.equal(await internal.isVisible(),false);
          await page.getByText('Kaka 的内部建议',{exact:true}).click();
          await internal.waitFor();assert.equal(await page.getByText('仅供参考，尤其是历史建议中的时间。以 JSO 预览和回执标注的北京时间为准。').isVisible(),true);await page.getByText('Kaka 的内部建议',{exact:true}).click();
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
          if(insertion)await page.getByLabel('关联 JSO 工单').selectOption({label:'协调浏览器待排工单 · 30 分钟'});
          await page.getByRole('button',{name:'生成 JSO 排程预览'}).click();
          await page.getByRole('heading',{name:'确认这次安排'}).waitFor();
          if(insertion)await page.getByText('期望时间不可用，以下是 JSO 能排出的时段。').waitFor();
          const originalTime=scheduled().find(row=>row.id===moving.id).planned_start;
          assert.notEqual(originalTime,newStart);
          const comparison=page.locator('.studio-owner-comparison');
          assert.deepEqual(await comparison.locator('dt').allTextContents(),['提报期望','原安排','现在能排']);
          if(capture&&insertion)await page.locator('.studio-owner-confirm').screenshot({path:join(capture,'桌面-时间对照.png'),animations:'disabled'});
          await page.locator('.studio-owner-confirm').getByRole('button',{name:/^确认 .*–/}).click();
          await page.locator('#studio-owner-status').filter({hasText:'JSO 已确认'}).waitFor();
          assert.ok(await page.locator('.studio-owner-applied').isVisible());
          if(capture)await page.locator('#studio-owner').screenshot({path:join(capture,insertion?'工作室-桌面.png':'工作室-手机.png'),animations:'disabled'});
          const confirmedStart=(await alice('matter?id='+m.requestId)).data.decision.start;
          if(insertion){
            assert.ok(confirmedStart>newStart); // Native preview allocated an alternate slot without adopting the other proposed order.
            assert.equal(scheduled().filter(row=>row.task_id===another.requestId).length,0);
          }else assert.equal(confirmedStart,newStart);
          assert.equal(scheduled().find(row=>row.task_id===(insertion?newOrder.requestId:moving.task_id)).planned_start,confirmedStart);
          await boardPage.reload();
          await panel.getByText('排期已确认',{exact:true}).waitFor();
          assert.match(await panel.locator('.studio-handoff-status').textContent(),/工作室已确认/);
          assert.doesNotMatch(await panel.locator('.studio-handoff-status').textContent(),/Kaka 内部/);
          assert.ok(await boardPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
          if(capture&&!insertion)await panel.screenshot({path:join(capture,'手机-已确认.png'),animations:'disabled'});
          if(!insertion)assert.equal(postCount,1);
          const reopened=await browser.newContext({viewport});
          try{
            const fresh=await reopened.newPage();
            fresh.on('pageerror',e=>errors.push(e.message));
            let reopenedSubmissions=0;
            fresh.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/studio-coordination/matter'))reopenedSubmissions++;});
            await fresh.goto(origin+'/board');
            assert.equal(await fresh.evaluate(()=>sessionStorage.getItem('jso.studio.lastConfirmed')),null);
            await fresh.getByRole('button',{name:'我的申请',exact:true}).click();
            await fresh.getByText('核验同事身份后，只查看你自己的申请，不会重新提交。').waitFor();
            assert.equal(await fresh.locator('.studio-history-item').count(),0);
            await fresh.getByLabel('同事验证码').fill(inv('alice'));
            await fresh.getByRole('button',{name:'验证身份',exact:true}).click();
            await fresh.getByRole('button',{name:new RegExp(m.requestId.slice(-8))}).click();
            await fresh.getByText('排期已确认',{exact:true}).waitFor();
            assert.equal(await fresh.locator('.studio-handoff-status').textContent(),await panel.locator('.studio-handoff-status').textContent());
            assert.equal(reopenedSubmissions,0);
          }finally{await reopened.close();}
          await publicBrowser.close();
          assert.deepEqual(errors,[]);
          await chrome.close();
        }
      }finally{await browser.close();}
    }
    const unresolved=payload({kind:'move',orderId:moving.task_id,date:'2026-10-19',startsAt:'2026-10-19T02:00:00.000Z'});
    await alice('matter',unresolved);
    const u=await preview(unresolved.requestId,moving.task_id,unresolved.startsAt);
    assert.equal(u.status,200,JSON.stringify(u));
    const beforeUnknown=rev();unknownBeforeReceipt=true;
    assert.equal((await confirm(unresolved.requestId,u.data.preview.version)).data.state,'decision_unknown');
    assert.equal((await confirm(unresolved.requestId,u.data.preview.version)).data.state,'decision_unknown');
    assert.equal(unknownCalls,1);
    assert.equal((await preview(unresolved.requestId,moving.task_id,unresolved.startsAt)).data.code,'STUDIO_RECONCILE_FIRST');
    assert.equal((await alice('matter?id='+unresolved.requestId)).data.state,'decision_unknown');
    assert.deepEqual(rev(),beforeUnknown);
  }finally{
    server.closeAllConnections();await new Promise(r=>server.close(r));runtime.close();f.close();
  }
});
