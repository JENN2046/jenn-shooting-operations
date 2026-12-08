import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
const port=Number(process.argv[2]||42829), origin='http://127.0.0.1:'+port;
const api=origin+'/api/demo/ask';
assert.equal((await (await fetch(api+'-mode')).json()).mode,'isolated-kaka');
const [ca,cb]=await Promise.all([fetch(origin+'/board'),fetch(origin+'/board')]);
const cookie=ca.headers.get('set-cookie').split(';')[0];
const other=cb.headers.get('set-cookie').split(';')[0];
const lookup=(role,requestId,credential=cookie)=>fetch(api+'?'+new URLSearchParams({role,requestId}),{headers:{cookie:credential}});
async function run(role,text,expected){
 const requestId=randomUUID();
 const res=await fetch(api,{method:'POST',headers:{cookie,origin,'content-type':'application/json'},
  body:JSON.stringify({role,requestId,text}),signal:AbortSignal.timeout(7000)});
 assert.equal(res.status,202);
 const admitted=await res.json();
 assert.ok(admitted.id,'ADMISSION_UNCONFIRMED, do not resend');
 assert.equal((await lookup(role==='customer'?'collaborator':'customer',requestId)).status,404);
 assert.equal((await lookup(role,requestId,other)).status,404);
 for(let tries=0;tries<65;tries++){
  const val=await (await lookup(role,requestId)).json();
  if(['failed','cancelled','review_required','waiting_approval'].includes(val.state))throw Error('Core '+val.state+'; '+admitted.id);
  if(val.state==='completed'){
   assert.equal(val.id,admitted.id);
   assert.equal(typeof val.text,'string');
   assert.ok(!val.text.includes('联调回执'));
   assert.match(val.text,expected);
   return {role,workId:val.id,responseSha256:createHash('sha256').update(val.text).digest('hex'),length:val.text.length};
  }
  await new Promise(r=>setTimeout(r,500));
 }
 throw Error('REPLY_UNCONFIRMED, do not resend; '+admitted.id);
}
for(const input of [
 ['customer','样例里的骑行小帽几点拍？用一句话答。',/09[:：]00/],
 ['collaborator','样例里今天拍完要交接什么？用一句话答。',/选片/],
]) console.log(JSON.stringify(await run(...input)));
