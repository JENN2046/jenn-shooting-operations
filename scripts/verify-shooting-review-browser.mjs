// Optional local Chrome check. Set JSO_PUPPETEER_MODULE to an installed
// puppeteer-core directory, and JSO_CHROME_EXECUTABLE to Chrome if needed.
// Intercept every request; neither a production host nor a listener is used.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync,existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {launch} from '../tests/support/first-launch-v3-fixture.mjs';

const chrome=createRequire(import.meta.url)(process.env.JSO_PUPPETEER_MODULE||'puppeteer-core');
const origin='http://127.0.0.1:56997',owner='/api/v3/business/shooting-intake',api='/api/v3/studio-coordination';
const assets=new Map([[owner+'-review','studio-shooting-owner.html'],[owner+'-review.js','studio-shooting-owner.js'],
  [owner+'-review.css','studio-shooting-owner.css'],[api+'/shooting-application','studio-shooting-intake.html'],
  [api+'/shooting-intake.js','studio-shooting-intake.js'],[api+'/shooting-intake.css','studio-shooting-intake.css'],
  ['/manage/orders','manage.html'],['/manage/today','manage.html'],['/manage/schedule','manage.html']]);
const browser=await chrome.launch({headless:true,executablePath:process.env.JSO_CHROME_EXECUTABLE||'/usr/bin/google-chrome',
  args:['--disable-background-networking','--disable-sync','--no-first-run']});
try{
  for(const width of [1366,390])await check(width);
}finally{await browser.close();}

async function check(width){
  const f=await launch(),page=await browser.newPage(),errors=[],posts=[];
  const card=(sku,shots)=>({id:randomUUID(),state:'received',submittedBy:'测试提报人',
    request:{sku,desiredDate:'2026-10-15',variants:[{color:'白色',shots,sample:'ready'}],attachmentIds:[],note:'首发三张'},deliveries:[]});
  const scene=card('SYN-A',['场景图']),mixed=card('SYN-B',['细节图','功能图']),scheduled=card('SYN-C',['3D图']);
  scheduled.request.variants.push({color:'黑色',shots:['3D图'],sample:'ready'});
  Object.assign(scheduled,{state:'scheduled',sessions:[{startsAt:'2026-10-12T01:00:00.000Z',endsAt:'2026-10-12T01:30:00.000Z'}]});
  const threeD=card('SYN-D',['3D图']),unknown=card('SYN-E',['未识别图种']);
  const awaiting=Object.assign(card('SYN-F',['3D图']),{state:'shooting_completed'});
  awaiting.request.variants.push({color:'黑色',shots:['3D图'],sample:'ready'});
  const whiteDelivery={color:'白色',version:1,path:'smb://jso-test.invalid/white',notification:'accepted'};
  awaiting.deliveries.push(whiteDelivery);
  const fulfilled=Object.assign(card('SYN-G',['3D图']),{state:'shooting_completed',deliveries:[whiteDelivery]});
  const unconfirmed=Object.assign(card('SYN-H',['3D图']),{state:'review_unknown'});
  const a='[data-intake-id="'+scene.id+'"] ',b='[data-intake-id="'+mixed.id+'"] ',c='[data-intake-id="'+scheduled.id+'"] ';
  const value=sel=>page.$eval(sel,e=>e.value);
  const noOverflow=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'horizontal overflow: '+page.url());
  const assertUnobstructed=async selectors=>{
    for(const selector of selectors){
      const hit=await page.$eval(selector,node=>{
        const {x,y,width,height}=node.getBoundingClientRect();
        return height>=44&&node.contains(document.elementFromPoint(x+width/2,y+height/2));
      });
      assert.ok(hit,`${selector} is obscured or has a short hit target at ${page.viewport().width}px`);
    }
    await noOverflow();
  };
  const checkResponsive=async selectors=>{
    for(const w of [320,390,720,721,1366]){
      await page.setViewport({width:w,height:850});
      await assertUnobstructed(selectors);
    }
    await page.setViewport({width,height:850});
  };
  try{
    page.setDefaultTimeout(6500);
    page.on('pageerror',e=>errors.push(e.message));
    await page.setViewport({width,height:850});
    await page.emulateTimezone('America/Los_Angeles');
    await page.setRequestInterception(true);
    page.on('request',r=>handle(r).catch(e=>{errors.push(e.message);void r.abort();}));
    async function handle(r){
      const url=new URL(r.url()),path=url.pathname;
      if(url.origin!==origin)return r.abort();
      const json=(data,status=200)=>r.respond({status,contentType:'application/json',body:JSON.stringify({ok:status<400,...data})});
      if(r.method()==='POST'){
        posts.push(path);
        if(path===owner+'/'+scene.id+'/approve'){
          const {submission,...command}=JSON.parse(r.postData());
          const {confirmed,...revisions}=command;
          assert.equal(confirmed,true);assert.equal(submission.kind,'场景');
          assert.equal(submission.shootingSubtype,'场景');assert.equal(submission.deliverables.count,3);
          const result=await f.ok('/api/v3/business/requests',{...revisions,submission:{...submission,
            operationId:'coffer-intake:'+scene.id,sku:scene.request.sku,desiredDate:scene.request.desiredDate,requestedBy:scene.submittedBy,uploadIds:[]}});
          Object.assign(scene,{state:'approved',orderId:result.requestId});
          return json({state:scene.state,orderId:scene.orderId});
        }
        if(path===owner+'/'+scheduled.id+'/delivery'){
          if(JSON.parse(r.postData()).path==='bad')return json({code:'STUDIO_DELIVERY_INVALID'},400);
          return r.abort('failed');
        }
        throw Error('Unexpected write: '+path);
      }
      if(path==='/api/v3/session')return json({enabled:true,authenticated:true,csrfToken:'synthetic'});
      if(path==='/api/v3/business/state')return json(await f.state());
      if(path==='/api/client-profile')return json({studioShooting:true});
      if(path===owner)return json({items:scene.orderId?[mixed,scene,scheduled,awaiting,fulfilled,unconfirmed]:[scheduled,scene,fulfilled,mixed,awaiting,threeD,unknown,unconfirmed],nextCursor:null});
      if(path===api+'/shooting-intake')return json(scheduled);
      if(/^\/board-fonts\/(xihei|chill|ipa)\.ttf$/.test(path)){
        return r.respond({contentType:'font/ttf',body:readFileSync('public'+path)});
      }
      const file=assets.get(path)||path.slice(1);
      if(/^[a-z0-9-]+\.(js|css|html)$/.test(file)&&existsSync('public/'+file))return r.respond({
        contentType:({js:'text/javascript',css:'text/css',html:'text/html'})[file.split('.').at(-1)]+'; charset=utf-8',
        body:readFileSync('public/'+file)});
      return r.respond({status:404});
    }
    await page.goto(origin+owner+'-review');
    await page.waitForSelector(a+'select[name=subtype]');
    assert.equal(await page.$eval(b+'.review-overview h4',e=>e.textContent),'拍摄需求');
    assert.equal(await page.$eval(b+'.review-shots strong',e=>e.textContent),'白色');
    assert.match(await page.$eval(b+'.review-sample',e=>e.textContent),/提报样品已到/);
    assert.doesNotMatch(await page.$eval(b+'.review-facts',e=>e.textContent),/参考附件.*0/);
    assert.equal(await page.$eval(b+'.review-extra',e=>e.open),false);
    await page.click(b+'.review-extra summary');
    assert.equal(await page.$eval(b+'.review-extra',e=>e.open),true);
    assert.equal(await page.$eval(b+'.review-extra p',e=>e.textContent),'首发三张');
    await page.click(b+'.review-extra summary');
    await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
    assert.deepEqual(await page.$$eval(b+'.review-form-group legend',els=>els.map(e=>e.textContent)),['确认拍摄','工单信息']);
    const grid=await page.$eval(b+'.review-approval',form=>{
      const [a,c]=[...form.querySelectorAll('.review-form-group')].map(e=>e.getBoundingClientRect());
      const card=form.closest('.review-card'), left=card.querySelector('.review-overview').getBoundingClientRect();
      return {sideBySide:c.left>a.left && Math.abs(a.top-c.top)<2,leftRatio:left.width/card.getBoundingClientRect().width};
    });
    assert.equal(grid.sideBySide,width===1366);
    if(width===1366)assert.ok(grid.leftRatio>=0.3&&grid.leftRatio<=0.36);
    assert.equal(await value(a+'[name=subtype]'),'场景');
    assert.equal(await value(b+'[name=subtype]'),'');
    assert.equal(await value('[data-intake-id="'+threeD.id+'"] [name=subtype]'),'产品3D主图');
    assert.equal(await page.$eval('[data-intake-id="'+threeD.id+'"] [name=subtype] option:checked', option=>option.textContent),'3D图');
    assert.equal(await value('[data-intake-id="'+unknown.id+'"] [name=subtype]'),'');
    assert.equal(await page.$eval(b+'[name=subtype]',e=>e.checkValidity()),false);
    assert.equal(await page.$eval(a+'[name=count]',e=>e.checkValidity()),false);
    assert.match(await page.$eval(c+'.review-facts',e=>e.textContent),/北京时间.*09:00.*09:30.*期望交付2026-10-15/);
    const stage=id=>page.$eval('[data-intake-id="'+id+'"]',e=>e.dataset.queueStage);
    assert.equal(await page.$eval('.review-card',e=>e.dataset.intakeId),scene.id);
    assert.equal(await stage(scheduled.id),'records');
    assert.equal(await stage(awaiting.id),'delivery');
    assert.equal(await stage(fulfilled.id),'records');
    assert.equal(await stage(unconfirmed.id),'records');
    assert.equal(await page.$('[data-intake-id="'+unconfirmed.id+'"] button[type=submit]'),null);
    assert.match(await page.$eval('#review-queue',e=>e.textContent),/本页处理.*待审核 · 4.*待登记交付 · 1.*其他记录 · 3/);
    assert.match(await page.$eval(c+'.review-action',e=>e.textContent),/已排期不代表可取片/);
    assert.ok(await page.$eval(c.trim(),e=>{
      const fact=e.querySelector('.review-confirmed-time'),action=e.querySelector('.review-action');
      return fact.compareDocumentPosition(action)&Node.DOCUMENT_POSITION_FOLLOWING;
    }));
    assert.equal(await page.$$eval(c+'.review-action button[type=submit]',list=>list.length),1);
    if(width===1366){
      await checkResponsive(['#view-switch a:first-of-type','#view-switch a[aria-current=page]','#refresh']);
    }
    assert.equal(await page.$('#owner-sky-motion'),null);
    await page.waitForSelector('#owner-night-sky:not([hidden])');
    assert.ok(await page.$eval('#owner-night-sky',node=>node.width>1&&node.height>1));
    assert.ok(await page.$eval(a+'.review-consent',node=>{
      const input=node.querySelector('input').getBoundingClientRect();
      const text=node.querySelector('span').getBoundingClientRect();
      return text.x>=input.right&&Math.abs(text.y-input.y)<6;
    }));
    await noOverflow();
    await page.type(b+'[name=lighting]','draft-B');await page.click(b+'[name=consent]');
    await page.select(c+'[name=color]','黑色');await page.type(c+'[name=path]','bad');await page.click(c+'[name=consent]');
    await page.type(a+'[name=count]','3');await page.type(a+'[name=lighting]','SOFT');
    await page.select(a+'[name=sampleStatus]','arrivedVerified');await page.click(a+'[name=consent]');await page.click(a+'.review-submit');
    await page.waitForSelector(a+'.review-schedule');
    assert.equal(await page.$eval(a+'.review-schedule',node=>node===document.activeElement),true);
    assert.equal(await stage(scene.id),'schedule');
    assert.match(await page.$eval('#review-queue',e=>e.textContent),/待排期 · 1/);
    assert.match(await page.$eval(a+'.review-action',node=>node.textContent),/已登记，尚未占档/);
    assert.equal(await value(b+'[name=lighting]'),'draft-B');
    assert.equal(await value(c+'[name=color]'),'黑色');assert.equal(await value(c+'[name=path]'),'bad');
    assert.equal(await page.$$eval('[name=consent]:checked',e=>e.length),0);
    const link=await page.$eval(a+'.review-schedule',e=>e.href);
    assert.equal(link,origin+'/manage/orders#shooting-order='+encodeURIComponent(scene.orderId));
    await page.click(c+'[name=consent]');await page.click(c+'.review-submit');
    await page.waitForFunction(()=>document.querySelector('#review-status').textContent.includes('共享盘目录'));
    assert.equal(await page.$eval(c+'.review-submit',e=>e.disabled),false);
    await page.type(c+'[name=path]','-updated');await page.click(c+'[name=consent]');await page.click(c+'.review-submit');
    await page.waitForFunction(()=>document.querySelector('#review-status').textContent.includes('不要重复提交'));
    assert.equal(await page.$eval(c+'.review-submit',e=>e.disabled),true);
    await page.reload();await page.waitForSelector(c+'.review-submit');
    // Only the uncertain color and version are fenced; white remains editable.
    assert.equal(await page.$eval(c+'.review-submit',e=>e.disabled),false);
    await page.select(c+'[name=color]','黑色');
    assert.equal(await page.$eval(c+'.review-submit',e=>e.disabled),true);
    await page.goto(link);await page.waitForFunction(()=>document.querySelector('#order-workhint').textContent.includes('来自申请审核'));
    assert.ok((await page.$eval('#order-workhint',e=>e.textContent)).includes(scene.orderId));
    await noOverflow();assert.equal((await f.state()).sessions.length,0);
    const ordersLeft=await page.$eval('#management-toolbar',e=>e.getBoundingClientRect().left);
    if(width===1366){
      await page.goto(origin+owner+'-review');
      await page.waitForSelector(a+'.review-schedule');
      assert.equal(await page.$eval('#management-toolbar',e=>e.getBoundingClientRect().left),ordersLeft);
      for(const route of ['/manage/today','/manage/today?glass=off','/manage/schedule']){
        await page.goto(origin+route);
        await page.waitForSelector('#view-switch:not([hidden])');
        await checkResponsive(['#view-switch #view-manage','#view-switch #view-settings','#workspace-controls summary']);
        if(route==='/manage/today'){
          assert.ok(await page.$eval('#daily-panel .daily-lead',e=>parseFloat(getComputedStyle(e,'::after').height)<=116));
          await page.setViewport({width:390,height:850});
          await page.click('#workspace-controls summary');
          assert.equal(await page.$eval('#workspace-controls',e=>e.open),true);
          await assertUnobstructed(['#workspace-controls #refresh']);
          await page.setViewport({width,height:850});
        }
      }
    }
    await page.goto(origin+api+'/shooting-application');await page.waitForSelector('#variants [data-field=color]');
    await page.type('[name=sku]','UNSAVED');
    await page.$eval('[name=files]',input=>{
      const files=new DataTransfer();
      files.items.add(new File(['%PDF-1.7'],'reference.pdf',{type:'application/pdf'}));
      input.files=files.files;input.dispatchEvent(new Event('change'));
    });
    await page.click('.lookup summary');
    await page.type('#lookup-request input',scheduled.id);await page.click('#lookup-request button');
    await page.waitForFunction(()=>document.querySelector('#lookup-details').textContent.includes('北京时间'));
    assert.equal(await value('[name=sku]'),'UNSAVED');assert.equal(await page.$eval('#shooting-request',e=>e.hidden),false);
    assert.equal(await page.$eval('#new-request',e=>e.hidden),true);await noOverflow();
    assert.equal(await page.$eval('[name=files]',e=>e.files[0].name),'reference.pdf');
    await page.type('.variant [data-field=color]','白色');
    await page.click('.variant .shot-options label');
    await page.click('#add-variant');
    await page.type('.variant:nth-child(2) [data-field=color]','黑色');
    await page.click('#add-variant');
    await page.type('.variant:nth-child(3) [data-field=color]','棕色');
    await page.click('.variant:nth-child(3) .shot-options label');
    await page.$eval('[name=desiredDate]',node=>{node.value='2026-10-17';});
    await page.click('#shooting-request button[type=submit]');
    const missing='.variant:nth-child(2)';
    await page.waitForSelector(missing+' [data-shot-error]',{visible:true});
    assert.equal(await page.$eval(missing+' [data-shot-error]',e=>e.textContent),'颜色 2（黑色）：请选择至少一种图。');
    assert.ok(await page.$eval(missing+' .shot-options input',e=>e===document.activeElement
      && e.getAttribute('aria-invalid')==='true' && !!document.getElementById(e.getAttribute('aria-describedby'))));
    assert.ok(await page.$eval(missing+' [data-shot-error]',e=>e.getBoundingClientRect().bottom<=innerHeight));
    await page.click(missing+' .shot-options label');
    assert.equal(await page.$eval(missing+' [data-shot-error]',e=>e.hidden),true);
    assert.equal(posts.length,3);assert.deepEqual(errors,[]);
    console.log('PASS',width,'scene, drafts, schedule, rejection, unknown, old receipt, layout and admin hit targets');
  }catch(e){console.error(errors,await page.evaluate(()=>document.body.innerText.slice(0,420)));throw e;}
  finally{await page.close();f.close();}
}
