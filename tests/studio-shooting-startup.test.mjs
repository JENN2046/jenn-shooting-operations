import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {statSync} from 'node:fs';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {launch} from './support/first-launch-v3-fixture.mjs';

test('normal JSO server can start an isolated shooting flow without opening the legacy coordination routes',async t=>{
  const f=await launch(); t.after(()=>f.close());
  const spare=createServer();
  await new Promise(resolve=>spare.listen(0,'127.0.0.1',resolve));
  const port=spare.address().port,origin='http://127.0.0.1:'+port;
  await new Promise(resolve=>spare.close(resolve));
  f.server.store.close();
  const filename=join(f.dataRoot,'shooting-intake-private.sqlite');
  const config={filename,origin,allowLoopback:true,ownerSubjectId:'Jenn',
    shareRoots:['smb://synthetic.example/studio'],
    verifiedBindings:[{subject:'chen',label:'小陈',staffId:'coffer-test-chen',statusToken:'s'.repeat(43)}]};
  const candidate=f.createServer('enabled',{studioShootingConfig:config});
  const closed=once(candidate.server,'close');
  t.after(async()=>{candidate.shutdown('TEST_CLOSE');await candidate.shutdownCompletion;});
  await new Promise(resolve=>candidate.server.listen(port,'127.0.0.1',resolve));
  assert.equal(statSync(filename).mode&0o777,0o600);
  const api='/api/v3/studio-coordination/';
  const bind=candidate.studioShooting.issueInviteFor('chen');
  assert.throws(()=>candidate.studioShooting.issueInviteFor('unmapped'),/STUDIO_SHOOTING_VERIFIED_BINDING_REQUIRED/);
  const invite=await fetch(origin+api+'redeem',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({code:bind})});
  assert.equal(invite.status,200);
  const cookie=invite.headers.get('set-cookie').split(';')[0];
  const status=async(path,headers={})=>(await fetch(origin+path,{headers})).status;
  assert.equal(await status(api+'shooting-application',{cookie}),200);
  assert.equal(await status(api+'shooting-application'),401);
  assert.equal(await status(api+'availability'),404);
  assert.equal(await status(api+'matter',{cookie}),404);
  assert.equal(await status('/internal/studio-coordination/authorize'),404);
  assert.equal(await status('/api/v3/business/shooting-intake'),401);
  candidate.shutdown('TEST_CLOSE');
  await closed;
  await candidate.shutdownCompletion;
});
