import assert from 'node:assert/strict';
import test from 'node:test';
import {chmodSync,linkSync,lstatSync,mkdtempSync,renameSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {recoveryBinding,closedStudioAuthorityConfig} from '../src/studio-authority-startup.mjs';
import {createStudioCoordinationRuntime} from '../src/studio-coordination-submit.mjs';

function files(t){
  const dir=mkdtempSync(join(tmpdir(),'private-studio-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'recovery.json'),filename=join(dir,'studio.sqlite');
  const authorityKeyFile=join(dir,'authority.key'),coreKeyFile=join(dir,'core.key');
  const create=(name,value='')=>writeFileSync(name,value,{flag:'wx',mode:0o600});
  create(authorityKeyFile,'A'.repeat(43));
  create(coreKeyFile,'B'.repeat(43));
  create(filename);
  create(file,JSON.stringify({origin:'https://studio.invalid',coreOrigin:'http://127.0.0.1:3801',
    filename,authorityKeyFile,coreKeyFile,storageId:'fixture',grants:[{subject:'fixture',orderId:'test'}]}));
  const env={HOST:'127.0.0.1',JSO_BUSINESS_RUNTIME:'enabled',JSO_PUBLIC_BOARD:'enabled',JSO_STUDIO_RECOVERY_FILE:file};
  return {env,dir,file,filename,authorityKeyFile,coreKeyFile};
}

test('review counterexample: 0644 recovery files under a 0755 folder fail closed without chmod',t=>{
  const {env,dir,file,authorityKeyFile,coreKeyFile}=files(t);
  for (const path of [file,authorityKeyFile,coreKeyFile])chmodSync(path,0o644);
  chmodSync(dir,0o755);
  let accepted=false;
  try{accepted=Boolean(recoveryBinding(env));}catch(e){assert.equal(e.message,'STUDIO_RECOVERY_CONFIG_INVALID');}
  console.log('PRIVATE_FILES',JSON.stringify({directory:'0755',config:'0644',keys:'0644',accepted}));
  assert.equal(accepted,false);
  assert.equal(lstatSync(dir).mode&0o777,0o755);
  assert.equal(lstatSync(coreKeyFile).mode&0o777,0o644);
});

test('owner-only config, keys, database and sidecars required individually',t=>{
  const {env,dir,file,filename,authorityKeyFile,coreKeyFile}=files(t);
  const check=()=>recoveryBinding(env);
  assert.ok(check());
  for(const path of [file,authorityKeyFile,coreKeyFile,filename,...['-wal','-shm','-journal'].map(s=>filename+s)]){
    if(path.startsWith(filename+'-'))writeFileSync(path,'',{flag:'wx',mode:0o600});
    for(const mode of [0o644,0o620,0o660]){
      chmodSync(path,mode);
      assert.throws(check,/STUDIO_RECOVERY_CONFIG_INVALID/);
    }
    chmodSync(path,0o600);
    assert.ok(check());
    linkSync(path,path+'.second');
    assert.throws(check,/STUDIO_RECOVERY_CONFIG_INVALID/);
    unlinkSync(path+'.second');
    renameSync(path,path+'.real');
    symlinkSync(path+'.real',path);
    assert.throws(check,/STUDIO_RECOVERY_CONFIG_INVALID/);
    unlinkSync(path);
    renameSync(path+'.real',path);
  }
  chmodSync(dir,0o750);
  assert.throws(check,/STUDIO_RECOVERY_CONFIG_INVALID/);
});

test('new file-backed studio uses private SQLite files and never adopts public files',t=>{
  const {dir,filename,authorityKeyFile}=files(t);
  unlinkSync(filename);
  const open=()=>createStudioCoordinationRuntime({filename,origin:'http://127.0.0.1:3001',allowLoopback:true,
    core:{submit(){},receipt(){}},authorityKey:'A'.repeat(43)});
  const runtime=open();
  try{
    for(const path of [filename,filename+'-wal',filename+'-shm']) {
      const stat=lstatSync(path);
      assert.equal(stat.mode&0o7777,0o600);
      assert.equal(stat.uid,process.geteuid());
    }
  }finally{runtime.close();}
  chmodSync(filename,0o644);
  assert.throws(open,/STUDIO_PRIVATE_STORAGE_REQUIRED/);
  chmodSync(filename,0o600);
  const env={HOST:'127.0.0.1',JSO_STUDIO_AUTHORITY_MODE:'closed',JSO_STUDIO_AUTHORITY_DB:filename,
    JSO_STUDIO_AUTHORITY_KEY_FILE:authorityKeyFile,JSO_STUDIO_AUTHORITY_MATTER:'synthetic'};
  assert.ok(closedStudioAuthorityConfig(env));
  chmodSync(authorityKeyFile,0o644);
  assert.throws(()=>closedStudioAuthorityConfig(env),/STUDIO_/);
  chmodSync(dir,0o755);
  assert.throws(open,/STUDIO_PRIVATE_STORAGE_REQUIRED/);
});

test('foreign owner is rejected even with exact private modes',t=>{
  const {env}=files(t);
  assert.ok(recoveryBinding(env));
  // Change only the effective-uid lookup in this test, never file ownership.
  const other=process.geteuid()+1;
  t.mock.method(process,'geteuid',()=>other);
  assert.throws(()=>recoveryBinding(env),/STUDIO_RECOVERY_CONFIG_INVALID/);
});

test('key file replaced after binding is rechecked before any credential read',async t=>{
  const {openStudioRecovery}=await import('../src/studio-authority-startup.mjs');
  const {env,coreKeyFile}=files(t);
  const binding=recoveryBinding(env);
  chmodSync(coreKeyFile,0o644);
  assert.throws(()=>openStudioRecovery(binding,null,Date.now,'unused'),/STUDIO_PRIVATE_STORAGE_REQUIRED/);
});
