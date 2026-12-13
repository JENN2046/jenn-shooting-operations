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
  ['/manage/orders','manage.html']]);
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
  const a='[data-intake-id="'+scene.id+'"] ',b='[data-intake-id="'+mixed.id+'"] ',c='[data-intake-id="'+scheduled.id+'"] ';
  const value=sel=>page.$eval(sel,e=>e.value);
  const noOverflow=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'horizontal overflow: '+page.url());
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
      if(path===owner)return json({items:scene.orderId?[mixed,scene,scheduled]:[scene,mixed,scheduled,threeD,unknown],nextCursor:null});
      if(path===api+'/shooting-intake')return json(scheduled);
      const file=assets.get(path)||path.slice(1);
      if(/^[a-z0-9-]+\.(js|css|html)$/.test(file)&&existsSync('public/'+file))return r.respond({
        contentType:({js:'text/javascript',css:'text/css',html:'text/html'})[file.split('.').at(-1)]+'; charset=utf-8',
        body:readFileSync('public/'+file)});
      return r.respond({status:404});
    }
    await page.goto(origin+owner+'-review');
    await page.waitForSelector(a+'select[name=subtype]');
    assert.equal(await value(a+'[name=subtype]'),'场景');
    assert.equal(await value(b+'[name=subtype]'),'');
    assert.equal(await value('[data-intake-id="'+threeD.id+'"] [name=subtype]'),'产品3D主图');
    assert.equal(await value('[data-intake-id="'+unknown.id+'"] [name=subtype]'),'');
    assert.equal(await page.$eval(b+'[name=subtype]',e=>e.checkValidity()),false);
    assert.equal(await page.$eval(a+'[name=count]',e=>e.checkValidity()),false);
    assert.match(await page.$eval(c+'.review-facts',e=>e.textContent),/期望交付2026-10-15.*北京时间.*09:00.*09:30/);
    await noOverflow();
    await page.type(b+'[name=lighting]','draft-B');await page.click(b+'[name=consent]');
    await page.select(c+'[name=color]','黑色');await page.type(c+'[name=path]','bad');await page.click(c+'[name=consent]');
    await page.type(a+'[name=count]','3');await page.type(a+'[name=lighting]','SOFT');
    await page.select(a+'[name=sampleStatus]','arrivedVerified');await page.click(a+'[name=consent]');await page.click(a+'.review-submit');
    await page.waitForSelector(a+'.review-schedule');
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
    assert.equal(posts.length,3);assert.deepEqual(errors,[]);
    console.log('PASS',width,'scene, drafts, schedule, rejection, unknown, old receipt, layout');
  }catch(e){console.error(errors,await page.evaluate(()=>document.body.innerText.slice(0,420)));throw e;}
  finally{await page.close();f.close();}
}
