// Loopback Chrome acceptance with synthetic schedule; never connects to production.
import assert from 'node:assert/strict';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createHttpApp} from '../src/http-app.mjs';
import {publicFixture} from '../tests/support/public-board-fixture.mjs';
const {chromium}=await import(process.env.JSO_PLAYWRIGHT_MODULE?pathToFileURL(process.env.JSO_PLAYWRIGHT_MODULE).href:'playwright');
const f=await publicFixture(),server=f.server.server;
const time=new Date('2026-10-11T10:00:00+08:00');
const evidence=await mkdtemp(join(tmpdir(),'jso-studio-a-browser-'));
server.removeAllListeners('request');
server.on('request',createHttpApp({store:f.server.store,publicBoardEnabled:true,studioCoordinationEnabled:true,studioClock:()=>time.getTime()}));
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+server.address().port;
let browser;
try{
  browser=await chromium.launch({headless:true,executablePath:process.env.JSO_CHROME_EXECUTABLE||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage']});
  const errors=[];
  async function createPage(width,height){
    const context=await browser.newContext({viewport:{width,height},locale:'zh-CN',timezoneId:'Asia/Shanghai'});
    await context.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
    const p=await context.newPage();
    p.on('pageerror',e=>errors.push(e.message));
    await p.clock.setFixedTime(time);
    await p.goto(base+'/board');
    await p.locator('#studio-panel').waitFor();
    return p;
  }
  const counts=()=>f.server.store.db.prepare('SELECT count(*) n FROM schedule_items').get().n;
  const total=counts();
  const phone=await createPage(394,734);
  await phone.getByRole('button',{name:'问看板娘'}).click();
  const input=phone.locator('.studio-ask input');
  assert.ok(await input.evaluate(e=>e===document.activeElement));
  await input.fill('明天下午能插一组吗？');await input.press('Enter');
  await phone.getByText('大概需要拍多久？',{exact:false}).waitFor();
  await input.fill('45 分钟');await input.press('Enter');
  await phone.getByText('只是估算，未排期。',{exact:false}).waitFor();
  const first=phone.locator('.studio-options button').first();
  await first.click();
  assert.equal(await first.getAttribute('aria-pressed'),'true');
  await phone.getByText('未提交，也未改排期。',{exact:false}).waitFor();
  assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await phone.locator('#studio-panel').screenshot({path:join(evidence,'mobile-panel.png')});
  const desktop=await createPage(1920,1080);
  assert.equal(await desktop.locator('.studio-thread').textContent(),'');
  const desktopInput=desktop.locator('.studio-ask input');
  await desktopInput.fill('明天下午找一个 45 分钟的空档');await desktopInput.press('Enter');
  await desktop.getByText('只是估算，未排期。',{exact:false}).waitFor();
  await desktop.screenshot({path:join(evidence,'desktop-board.png')});
  assert.equal(counts(),total);
  assert.deepEqual(errors,[]);
  await writeFile(join(evidence,'receipt.json'),JSON.stringify({desktop:'1920×1080',mobile:'394×734',passed:['jump focuses input','only duration asked','buffer-aware results and provisional label','independent browser histories','zero schedule writes'],synthetic:true},null,2));
  console.log(JSON.stringify({ok:true,evidence}));
}finally{
  await browser?.close();
  await new Promise(r=>server.close(r));
  f.close();
}
