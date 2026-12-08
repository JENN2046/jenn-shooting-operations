import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const origin='http://127.0.0.1:42828', api=origin+'/api/demo/ask';
const getCookie=async()=>(await fetch(origin+'/board')).headers.get('set-cookie').split(';')[0];
const [a,b]=await Promise.all([getCookie(),getCookie()]);
const body={role:'customer',text:'我这单什么时候拍？',requestId:randomUUID()};
const send=(cookie=undefined,value=body,from=origin)=>fetch(api,{method:'POST',headers:{'content-type':'application/json',origin:from,...(cookie&&{cookie})},body:JSON.stringify(value)});
const read=(cookie,role,id)=>fetch(api+'?'+new URLSearchParams({role,requestId:id}),{headers:{cookie}});
assert.equal((await send()).status,401);
assert.equal((await send(a,body,'http://127.0.0.1:1')).status,403);
assert.equal((await send(a,{...body,agent:'alternate'})).status,400);
const response=await send(a);
assert.equal(response.status,202);
const init=await response.json();
assert.ok(init.id,JSON.stringify(init));
const again=await send(a);
assert.equal((await again.json()).id,init.id);
assert.equal((await send(a,{...body,text:'重复但内容已变'})).status,409);
assert.equal((await read(a,'collaborator',body.requestId)).status,404);
assert.equal((await read(b,'customer',body.requestId)).status,404);
async function final(role,id){
 for(let i=0;i<30;i++){
  const value=await (await read(a,role,id)).json();
  if(value.state==='completed'){assert.match(value.text,/联调回执（非 Kaka）/);return value}
  if(value.state==='failed')throw Error(JSON.stringify(value));
  await new Promise(r=>setTimeout(r,160))
 }
 throw Error('Timeout');
}
const col={role:'collaborator',text:'今天有什么交接？',requestId:randomUUID()};
assert.equal((await send(a,col)).status,202);
const [customer,collaborator]=await Promise.all([final('customer',body.requestId),final('collaborator',col.requestId)]);
assert.notEqual(customer.id,collaborator.id);
assert.match(customer.text,/客户/);
assert.match(collaborator.text,/协作者/);
console.log('PASS: real Core Work/receipt, duplicate original ID, roles and browser session separation; fixture provider only.');
