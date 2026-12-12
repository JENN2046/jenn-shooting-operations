// Optional local Chrome acceptance with synthetic data on loopback only.
// Set JSO_PUPPETEER_MODULE to an installed puppeteer-core directory,
// JSO_CHROME_EXECUTABLE to Chrome, and JSO_BROWSER_EVIDENCE for screenshots.
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHttpApp} from '../src/http-app.mjs';
import {createStudioCoordinationRuntime} from '../src/studio-coordination-submit.mjs';
import {publicFixture} from '../tests/support/public-board-fixture.mjs';

const chrome = createRequire(import.meta.url)(process.env.JSO_PUPPETEER_MODULE || 'puppeteer-core');
const f = await publicFixture({multiReference:true});
const store = f.server.store;
const now = Date.parse('2026-10-12T07:00:00+08:00');
const evidence = process.env.JSO_BROWSER_EVIDENCE || await mkdtemp(join(tmpdir(), 'jso-studio-booking-'));
await mkdir(evidence, {recursive:true});
const posts = [], errors = [];
const server = createServer((req, res) => {
  if (req.method !== 'GET') {
    posts.push(req.url);
    res.writeHead(405).end();
    return;
  }
  return app(req, res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + server.address().port;
const runtime = createStudioCoordinationRuntime({origin:base, filename:':memory:', orderDb:store.db,
  authorityKey:'X'.repeat(43), allowLoopback:true, clock:()=>now,
  core:{submit:async()=>{ throw Error('unexpected Core write'); }, receipt:async()=>null}});
const app = createHttpApp({store, publicBoardEnabled:true, studioCoordinationEnabled:true,
  studioCoordinationRuntime:runtime, studioClock:()=>now});
const readScheduleCount = () => store.db.prepare('SELECT count(*) n FROM schedule_items').get().n;
const before = readScheduleCount();
let browser;
try {
  browser = await chrome.launch({headless:true, executablePath:process.env.JSO_CHROME_EXECUTABLE || '/usr/bin/google-chrome',
    args:['--disable-background-networking','--disable-sync','--no-first-run']});
  for (const width of [390, 1024, 1366]) {
    const phone = width === 390, sideBySide = width >= 1366;
    const context = await browser.createBrowserContext();
    const p = await context.newPage();
    p.setDefaultTimeout(5500);
    await p.setViewport({width, height:phone ? 844 : 850, hasTouch:phone});
    await p.emulateTimezone('Asia/Shanghai');
    await p.evaluateOnNewDocument((stamp) => {
      const RealDate = Date;
      window.Date = new Proxy(RealDate,{
        construct(target,args,newTarget) { return Reflect.construct(target,args.length ? args : [stamp],newTarget); },
        get(target,prop) { return prop === 'now' ? () => stamp : Reflect.get(target,prop); },
      });
    }, now);
    await p.setRequestInterception(true);
    p.on('request', r => r.url().startsWith(base + '/') ? r.continue() : r.abort());
    p.on('pageerror', e => errors.push(e.message));
    const noOverflow = () => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    const visible = sel => p.$eval(sel, el => !!el.getClientRects().length);
    const hitHeight = sel => p.$eval(sel, el => el.getBoundingClientRect().height);
    const snap = name => p.screenshot({path:join(evidence, width + '-' + name + '.png')});
    const press = sel => phone ? p.tap(sel) : p.click(sel);
    await p.goto(base+'/board', {waitUntil:'networkidle0'});
    await p.waitForSelector('#studio-panel', {visible:true});
    await p.evaluate(() => document.fonts.ready);
    assert.ok(await noOverflow());
    assert.equal(await visible('#studio-jump'), !sideBySide);
    const face = await p.$eval('a.brand',el=>el.innerText);
    assert.equal(face,'拍摄工作台');
    const compact3d = await p.$$eval('.session-summary', buttons => buttons.some(button =>
      button.getClientRects().length && button.getAttribute('aria-label')?.includes('3D图') &&
      button.querySelector('.session-name')?.textContent === '3D图'));
    assert.ok(compact3d, 'public card uses the short label in both visual and accessible text');
    if (phone) {
      const times = await p.$$eval('#day-agenda .ticket-time', els=>els.map(el=>el.innerText));
      assert.equal(times.length, 5);
      assert.equal(times[0], '09:00–09:30');
      assert.ok(await hitHeight('#day-agenda .session-summary') >= 44);
      assert.equal(await visible('#day-agenda .status-badge'),true);
    }
    if (phone) {
      await press('#day-agenda .session-summary');
      const card='#session-dialog[open]';
      await p.waitForFunction(sel=>[...document.querySelectorAll(sel+' .reference-zoom img')].filter(img=>img.naturalWidth).length===2,{},card);
      assert.equal(await p.$eval(card,el=>el.querySelector('.visitor-card-range').textContent),'09:00–09:30');
      assert.equal(await p.$eval(card,el=>el.querySelector('.visitor-card-time-label,.session-hero-zoom')),null);
      await press(card+' .reference-item:not([hidden]) .reference-zoom');
      const lightbox='.reference-lightbox[open]';
      await p.waitForSelector(lightbox+' img',{visible:true});
      const photo=()=>p.$eval(lightbox+' img',img=>img.alt);
      const swipe=async (sel,dx,dy)=>{
        const el=await p.$(sel);const box=await el.boundingBox();
        const x=box.x+box.width/2,y=box.y+box.height/2;
        await p.touchscreen.touchStart(x,y);
        for(let i=1;i<=5;i++)await p.touchscreen.touchMove(x+dx*i/5,y+dy*i/5);
        await p.touchscreen.touchEnd();
      };
      assert.equal(await photo(),'Synthetic reference.png');
      await swipe(lightbox+' img',0,-70);
      assert.equal(await photo(),'Synthetic reference.png');
      await swipe(lightbox+' img',-85,0);
      assert.equal(await photo(),'Synthetic second angle.png');
      assert.equal(await p.$eval(lightbox+' a',a=>a.download),'Synthetic second angle.png');
      await swipe(lightbox+' img',85,0);
      assert.equal(await photo(),'Synthetic reference.png');
      await p.keyboard.press('ArrowRight');
      assert.equal(await photo(),'Synthetic second angle.png');
      await p.keyboard.press('Escape');
      await p.waitForFunction(sel=>document.activeElement?.matches(sel+' .reference-item:not([hidden]) .reference-zoom')&&document.activeElement.querySelector('img').alt==='Synthetic second angle.png',{},card);
      await p.keyboard.press('Escape');
    }
    if (width === 1024) {
      // Resize the calendar independently of the window and preserve the selected day.
      const selectedDay = await p.$eval('.week-dayhead[aria-pressed=true]', node=>node.textContent);
      for (const size of [759,760]) {
        await p.$eval('.calendar-area',(node,value)=>{node.style.inlineSize=value+'px';},size);
        await p.waitForFunction(value=> {
          const pane=document.querySelector('.calendar-area');
          const lane=document.querySelector('.week-lane');
          return Math.round(pane.getBoundingClientRect().width)===value &&
            Boolean(lane?.getClientRects().length)===(value>=760);
        },{},size);
        assert.equal(await p.$eval('.week-dayhead[aria-pressed=true]', node=>node.textContent),selectedDay);
        if (size===760) assert.ok(await p.$$eval('.week-lane .session-name', nodes=>nodes.filter(n=>n.getClientRects().length).every(n=>{
          const range=document.createRange();range.selectNodeContents(n);
          return range.getBoundingClientRect().width<=n.getBoundingClientRect().width;
        })), 'all synthetic calendar labels fit at the 760px boundary');
      }
      await p.$eval('.calendar-area',node=>{node.style.removeProperty('inline-size');});
    }
    await snap('week');
    await press('#view-month');
    assert.ok(await noOverflow());
    await snap('month');
    if (phone) {
      assert.equal(await visible('.month-more'),false);
      assert.ok(await visible('#day-agenda .ticket-time'));
    } else {
      const selector = '.month-more[data-month-more="2026-10-12"]';
      assert.equal(await p.$eval(selector, el=>el.textContent), '另 3 场');
      assert.equal(await p.$eval(selector, el=>el.parentElement.querySelectorAll('.month-session').length), 2);
      assert.ok(await hitHeight(selector) >= 44);
      const rowHeight = await p.$eval(selector, el=>el.closest('.calendar-day').getBoundingClientRect().height);
      await p.focus(selector);
      await p.keyboard.press('Enter');
      await p.waitForSelector('#month-day-dialog[open]');
      assert.equal(await p.$$eval('#month-day-sessions .session-summary', els=>els.length),5);
      assert.equal(await p.$eval(selector, el=>el.closest('.calendar-day').getBoundingClientRect().height),rowHeight);
      if (sideBySide) await snap('month-all');
      const last = '#month-day-sessions .session-card:last-child .session-summary';
      await p.focus(last);
      await p.keyboard.press('Enter');
      await p.waitForSelector('#session-dialog[open]');
      assert.match(await p.$eval('#session-dialog-content', el=>el.innerText), /场景/u);
      await p.keyboard.press('Escape');
      await p.waitForSelector('#session-dialog:not([open])');
      await p.keyboard.press('Escape');
      await p.waitForFunction(sel=>document.activeElement.matches(sel), {}, selector);
    }
    await press('#view-week');
    if (!sideBySide) {
      await press('#studio-jump');
      assert.ok(await p.$eval('.studio-ask textarea',el=>el===document.activeElement));
    }
    assert.equal(await p.$eval('.studio-thread',el=>el.textContent), '');
    const input = '.studio-ask textarea';
    const queries=[];
    p.on('request',r=>{const u=new URL(r.url());if(u.pathname.endsWith('/availability'))queries.push(u.searchParams);});
    const friday='.week-dayhead[aria-label^="2026-10-16"]';
    await press(friday);
    if (!sideBySide)await press('#studio-jump');
    await p.type(input,'45 分钟能拍吗？');
    await p.keyboard.press('Enter');
    await p.waitForFunction(()=>document.querySelector('.studio-result-title')?.textContent.includes('2026-10-16 · 45 分钟'));
    assert.equal(queries.at(-1).get('date'),'2026-10-16');
    assert.equal(queries.at(-1).get('duration'),'45');
    const queryCount=queries.length;
    await p.type(input,'明天 30–45 分钟能拍吗？');
    await p.keyboard.press('Enter');
    await p.waitForFunction(()=>document.querySelector('.studio-thread')?.innerText.includes('没确定需要多久'));
    assert.equal(queries.length,queryCount,'an ambiguous duration must not make a query');
    await p.type(input,'后天上午能安排吗？');
    await p.keyboard.press('Enter');
    await p.waitForFunction(()=>document.querySelector('.studio-thread')?.innerText.includes('大概需要拍多久？'));
    await p.type(input,phone?'一小时半':'一个半小时');
    await p.keyboard.press('Enter');
    await p.waitForFunction(()=>document.activeElement?.classList.contains('studio-result-title'));
    assert.equal(queries.at(-1).get('date'),'2026-10-14');
    assert.equal(queries.at(-1).get('duration'),'90');
    assert.match(await p.$eval('.studio-result-title',el=>el.innerText),/2026-10-14 · 90 分钟 · 北京时间/u);
    const apply = '.studio-slot-apply';
    assert.equal(await visible('.studio-examples'),false);
    assert.equal(await visible('.studio-new'),true);
    assert.equal(await p.$eval('.studio-result-title h3',el=>el.textContent),'可申请时段');
    assert.ok(await p.$eval('.studio-transcript', e=>!e.open && !!e.querySelector('.studio-thread').textContent),
      'earlier turns are still available, but cannot push the result below the fold');
    assert.ok(await p.$eval('.studio-options', e=>e.getBoundingClientRect().bottom <= document.querySelector('.studio-ask').getBoundingClientRect().top));
    assert.equal(await p.$$eval('.studio-slot-apply.primary', els=>els.length),1);
    assert.match(await p.$eval('.studio-slot-note',el=>el.innerText), /20 分钟拍后缓冲 · 尚未占位/u);
    assert.ok(await p.$eval(apply, el=>{
      const box=el.getBoundingClientRect(), feed=el.closest('.studio-feed').getBoundingClientRect();
      return box.top >= Math.max(0,feed.top) && box.bottom <= Math.min(innerHeight,feed.bottom) &&
        document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)?.closest('button') === el;
    }), 'first Apply button is immediately visible and tappable at width '+width);
    assert.ok(await hitHeight(apply) >= 44);
    await snap('query');
    if (phone) await p.tap(apply);
    else {
      await p.keyboard.press('Tab');
      assert.ok(await p.$eval(apply,el=>el===document.activeElement));
      await p.keyboard.press('Enter');
    }
    await p.waitForSelector('.studio-draft', {visible:true});
    assert.equal(await p.$eval('.studio-draft [name="time"]',el=>el.value), '2026-10-14T09:00');
    assert.equal(await p.$eval('.studio-draft [name="duration"]',el=>el.value), '90');
    assert.match(await p.$eval('.studio-form-note',el=>el.innerText), /不是直接预订/u);
    assert.ok(await noOverflow());
    await p.evaluate(()=>document.querySelector('.studio-panel').scrollIntoView({block:'start'}));
    await snap('draft');
    await p.type('.studio-draft [name=reason]','合成申请，不提交');
    await press('.studio-draft button[type=submit]');
    await p.waitForSelector('.studio-confirm', {visible:true});
    assert.match(await p.$eval('.studio-review',el=>el.innerText),/10\/14 09:00（北京时间）\s+拍摄时长\s+90 分钟/u);
    await snap('confirm');
    await p.waitForSelector('.studio-verify', {visible:true});
    assert.equal(await visible('.studio-send'),false);
    await snap('verify');
    await press('.studio-edit');
    assert.equal(await p.$eval('.studio-draft [name="time"]',el=>el.value), '2026-10-14T09:00');
    assert.equal(await p.$eval('.studio-draft [name="duration"]',el=>el.value), '90');
    assert.equal(await p.$eval('.studio-draft [name="reason"]',el=>el.value), '合成申请，不提交');
    await press('.studio-cancel');
    assert.ok(await p.$eval(apply,el=>el===document.activeElement));
    assert.match(await p.$eval('.studio-result-title',el=>el.innerText),/2026-10-14 · 90 分钟/u);
    assert.match(await p.$eval('.week-dayhead[aria-pressed=true]',el=>el.getAttribute('aria-label')),/^2026-10-16/u);
    await snap('return');
    await context.close();
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual(posts,[]);
  assert.equal(readScheduleCount(),before);
  await writeFile(join(evidence,'receipt.json'),JSON.stringify({viewports:[390,1024,1366],synthetic:true,
    passed:['visible agenda times and states','desktop toolbar deduplication','compact month with keyboard access to all five sessions',
      'fresh context isolation','lookup questions and 20 minute buffer','first application action immediately visible',
      'keyboard and emulated touch open draft with chosen slot','collapsed transcript does not displace results',
      'draft survives review and verification navigation; returning resumes the original slot','zero POSTs or schedule changes']},null,2));
  console.log(JSON.stringify({ok:true,evidence}));
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  runtime.close();
  f.close();
}
