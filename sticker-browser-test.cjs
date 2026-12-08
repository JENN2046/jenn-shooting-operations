const assert=require('node:assert/strict');
const path=require('node:path');
const home=require('node:os').homedir();
const puppeteer=require(path.join(home,'AGENTS_OS_Workspace/worktrees/novav2-stage4-linux-20261206/apps/desktop/node_modules/puppeteer'));
(async()=>{
 const port=Number(process.argv[2]||42829), origin='http://127.0.0.1:'+port;
 assert.equal((await (await fetch(origin+'/api/demo/ask-mode')).json()).mode,'isolated-kaka');
 const browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
  const page=await browser.newPage();await page.setViewport({width:394,height:734});
  await page.goto(origin+'/board',{waitUntil:'networkidle0'});
  await page.waitForSelector('#ask-jso',{visible:true});
  await page.type('#ask-jso-input','请回复收到，并按你的原生格式发一个 DS 表情包里的ok.jpg 表情。');
  await page.click('#ask-jso-form button[type=submit]');
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('#ask-jso-log img')).some(i=>i.complete&&i.naturalWidth>0),{timeout:33000});
  const src=await page.$eval('#ask-jso-log img',it=>it.src);
  assert.equal(new URL(src).origin,origin);
  let check=await fetch(src);
  assert.equal(check.status,401);
  const cookie=(await (await fetch(origin+'/board')).headers.get('set-cookie')).split(';')[0];
  check=await fetch(src,{headers:{cookie}});
  assert.equal(check.status,404);
  const altered=new URL(src);altered.searchParams.set('role','collaborator');
  const wrongRole=await page.evaluate(async u=>(await fetch(u)).status,altered.href);
  assert.equal(wrongRole,404);
  const info=await page.$eval('#ask-jso-log img',it=>({width:it.naturalWidth,height:it.naturalHeight}));
  console.log('PASS actual Kaka sticker image decoded in Chrome, unauthorized draws denied',info.width,info.height);
  await page.close();
 }finally{await browser.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1});
