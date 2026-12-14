import {createHash,randomBytes} from 'node:crypto';
import {dirname,isAbsolute,resolve} from 'node:path';
import {fstatSync,lstatSync,openSync,closeSync,realpathSync} from 'node:fs';
import {createStudioCoordinationRuntime} from './studio-coordination-submit.mjs';
import {studioShootingUploadPort} from './studio-shooting-upload-port.mjs';

const subjectId=/^[A-Za-z0-9._:-]{1,120}$/u;
const privateToken=/^[A-Za-z0-9_-]{43,128}$/u;
const digest=value=>createHash('sha256').update(value).digest('hex');
const routes=new Set([
  '/api/v3/studio-coordination/shooting-entry',
  '/api/v3/studio-coordination/shooting-entry.js',
  '/api/v3/studio-coordination/shooting-application',
  '/api/v3/studio-coordination/shooting-intake.js',
  '/api/v3/studio-coordination/shooting-intake.css',
  '/api/v3/studio-coordination/shooting-intake',
  '/api/v3/studio-coordination/shooting-intake/uploads',
  '/api/v3/studio-coordination/colleague',
  '/api/v3/studio-coordination/redeem',
  '/internal/studio-shooting/status',
  '/api/v3/business/shooting-intake-review',
  '/api/v3/business/shooting-intake-review.js',
  '/api/v3/business/shooting-intake-review.css'
]);
export const isStudioShootingRoute=pathname=>routes.has(pathname)||pathname==='/api/v3/business/shooting-intake'
  ||/^\/api\/v3\/business\/shooting-intake\/[a-f0-9-]+\/(?:approve|delivery|attachments\/[A-Za-z0-9._:-]+)$/u.test(pathname);

export function openStudioShootingRuntime({
  filename,origin,store,databasePath,clock,writeAdmissionControl,ownerSubjectId,shareRoots,verifiedBindings,allowLoopback=false
}){
  if(typeof filename!=='string'||!isAbsolute(filename)||filename!==resolve(filename)||dirname(filename)!==realpathSync(dirname(filename))||filename===realpathSync(databasePath)||
      !writeAdmissionControl||typeof writeAdmissionControl.isDisabled!=='function'||
      !Array.isArray(verifiedBindings)||!verifiedBindings.length||
      !Array.isArray(shareRoots)||!shareRoots.length)throw Error('STUDIO_SHOOTING_STARTUP_CONFIG_REQUIRED');
  const people=new Map(), credentials=new Map(), staff=new Set();
  for(const binding of verifiedBindings){
    const {subject,label,staffId,statusToken}=binding??{};
    if(typeof subject!=='string'||!subjectId.test(subject)||people.has(subject)||
       typeof label!=='string'||!label.trim()||label.length>100||
       typeof staffId!=='string'||!subjectId.test(staffId)||staff.has(staffId)||
       typeof statusToken!=='string'||!privateToken.test(statusToken)||credentials.has(digest(statusToken)))
       throw Error('STUDIO_SHOOTING_VERIFIED_BINDING_REQUIRED');
    people.set(subject,{label:label.trim(),staffId});
    staff.add(staffId);
    credentials.set(digest(statusToken),subject);
  }
  // Dedicated private coordinator file; refuse symlinks, aliases and unrelated state.
  let fd;
  try{
    let existing;
    try{existing=lstatSync(filename);}catch(e){if(e.code!=='ENOENT')throw e;}
    if(existing?.isSymbolicLink()||existing&&(!existing.isFile()||existing.nlink!==1))throw Error('invalid');
    fd=openSync(filename,existing?'r+':'wx',0o600);
    const actual=fstatSync(fd), owner=process.getuid?.();
    if(!actual.isFile()||actual.nlink!==1||(actual.mode&0o077)!==0||
      owner!==undefined&&actual.uid!==owner)throw Error('invalid');
  }catch{throw Error('STUDIO_SHOOTING_PRIVATE_DB_REQUIRED');}
  finally{if(fd!==undefined)closeSync(fd);}
  const off=()=>{throw Error('STUDIO_COORDINATION_DISABLED');};
  const runtime=createStudioCoordinationRuntime({
    filename,origin,allowLoopback,clock:()=>clock().getTime(),orderDb:store.db,
    // The independent shooting runtime must never expose the old coordination lane.
    authorityKey:randomBytes(32).toString('base64url'),core:{submit:off,receipt:off},
    shootingIntake:{enableReview:true,ownerSubjectId,writeAdmission:()=>!writeAdmissionControl.isDisabled(),
      uploadStore:studioShootingUploadPort(store),channelStatusSubject:token=>credentials.get(digest(token)),
      delivery:{shareRoots,recipientFor:subject=>people.get(subject)?.staffId}}
  });
  return {
    handle:(req,res,url,auth)=>isStudioShootingRoute(url.pathname)?runtime.handle(req,res,url,auth):false,
    sendNext:runtime.sendShootingDelivery,
    agentDelivery:runtime.agentDelivery,
    issueInviteFor(subject){
      if(writeAdmissionControl.isDisabled())throw Error('WRITE_ADMISSION_DISABLED');
      const entry=people.get(subject);
      if(!entry)throw Error('STUDIO_SHOOTING_VERIFIED_BINDING_REQUIRED');
      return runtime.issueVerifiedInvite({subject,label:entry.label});
    },
    close:runtime.close
  };
}
