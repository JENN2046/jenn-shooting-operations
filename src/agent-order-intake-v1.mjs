import { constants, openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { digestCanonicalJsonSchedulingV1 as digest } from './scheduling-contract-v1.mjs';
import { schedulingOperationIdOwnersV1 } from './sqlite-scheduling-operation-id-v1.mjs';
import { validateV3Submission } from './contract-validator.mjs';
import { validV3FlatOrder, validPendingOrderEdit } from './business-order-v3.mjs';

import { createTrustedPrincipal } from './authorization-v2.mjs';
import { exactScheduleOperation, scopeNote, workNote } from './agent-exact-schedule-v1.mjs';

export const intakeRoute = '/api/v3/agent/order-intake';
const id = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/u;
const identity = /^[A-Za-z0-9_-]{1,160}$/u;
const hex = /^[a-f0-9]{64}$/u;
const imageType = /^image\/(jpeg|png|gif|webp|heic)$/u;
const exact = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const sha = value => createHash('sha256').update(value).digest('hex');
const decline = (status, code, extra) => ({ status, body: { ok: false, code, ...extra } });
const accept = body => ({ status: 200, body: { ok: true, ...body } });
const attemptKind = 'agent.order-intake.attempt.v1';
export const maxIntakeBody = 57 * 1024 * 1024;
const maxImage = 12 * 1024 * 1024;
const maxImages = 40 * 1024 * 1024;

// Separate issuer key for THIS operation family (not a JSO credential or
// admin principal). Operator provisions the identity/resource binding once;
// native approval in Core is the only per-order human step.
const purpose = 'jso-pending-order-v1';
const editPurpose = 'jso-order-edit-v1';
const calendarPurpose = 'jso-calendar-preview-v1';
const exactPreviewPurpose='jso-exact-schedule-preview-v1';
const exactWritePurpose='jso-exact-schedule-v1';
const inspectPurpose = 'jso-order-inspect-v1';
const reschedulePurpose='jso-reschedule-preview-v1';
const progressPurpose='jso-shooting-progress-v1';
const deliveryPurpose='jso-delivery-registration-v1';
const deliveryOperation=/^JSO-DELIVERY:[A-Za-z0-9_-]{8,100}$/u;
const allowedCapabilities = new Set(['create','edit','calendar','reschedule_preview','progress','record_delivery','schedule_exact']);
const orderKey=/^[A-Za-z0-9][A-Za-z0-9._:-]{1,159}$/u;
const field=(value,max)=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=max&&value.isWellFormed()&&!/[\u0000-\u001f\u007f]/u.test(value);
const canonical64 = /^[A-Za-z0-9_-]+$/u;
function readAuthority(file) {
  let fd;
  try {
    if (!file || !isAbsolute(file) || !process.getuid) return null;
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || ![0, process.getuid()].includes(stat.uid) ||
      (stat.mode & 0o027) || stat.size > 16384) return null;
    const bytes = Buffer.alloc(16385);
    const length = readSync(fd, bytes, 0, bytes.length, 0);
    if (length > 16384) return null;
    const p = JSON.parse(bytes.subarray(0, length));
    const capabilities = Object.hasOwn(p??{},'capabilities') ? p.capabilities : ['create'];
    if (!exact(p, ['ownerId', 'publicKeySpki', 'resourceIds', 'expiresAt',...(Object.hasOwn(p??{},'capabilities')?['capabilities']:[])]) ||
      !Array.isArray(capabilities) || !capabilities.length || new Set(capabilities).size!==capabilities.length ||
      !capabilities.every(c=>allowedCapabilities.has(c)) ||
      typeof p.ownerId !== 'string' || !identity.test(p.ownerId) ||
      typeof p.publicKeySpki !== 'string' || !canonical64.test(p.publicKeySpki) ||
      !resourceScope(p.resourceIds) || !Number.isSafeInteger(p.expiresAt)) return null;
    const der = Buffer.from(p.publicKeySpki, 'base64url');
    const key = createPublicKey({ key: der, type: 'spki', format: 'der' });
    if (key.asymmetricKeyType !== 'ed25519' || der.toString('base64url') !== p.publicKeySpki) return null;
    return { ...p, capabilities, key, bindingId: digest(p) };
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}
const resourceScope = ids => Array.isArray(ids) && ids.length > 0 &&
  ids.every(r => typeof r === 'string' && identity.test(r)) && new Set(ids).size === ids.length;
const validDigest = v => typeof v === 'string' && /^sha256:[a-f0-9]{64}$/u.test(v);
function proof(request, authority, now) {
  try {
    const match = /^Bearer ([A-Za-z0-9_-]{16,4096})\.([A-Za-z0-9_-]{86})$/u.exec(request.headers.authorization || '');
    if (!match || authority.expiresAt <= now) return null;
    const packet = Buffer.from(match[1], 'base64url'), sig = Buffer.from(match[2], 'base64url');
    if (packet.toString('base64url') !== match[1] || sig.toString('base64url') !== match[2] ||
        !verify(null, packet, authority.key, sig)) return null;
    const claim = JSON.parse(packet);
    if (!exact(claim, ['purpose', 'ownerId', 'workId', 'operationId', 'resourceIds', 'method', 'intentDigest', 'expiresAt']) ||
      ![purpose,editPurpose,calendarPurpose,exactPreviewPurpose,exactWritePurpose,inspectPurpose,reschedulePurpose,progressPurpose,deliveryPurpose].includes(claim.purpose) || claim.ownerId !== authority.ownerId ||
      typeof claim.workId !== 'string' || !identity.test(claim.workId) ||
      typeof claim.operationId !== 'string' || !id.test(claim.operationId) || claim.operationId.startsWith('jso-intake-attempt:') ||
      !resourceScope(claim.resourceIds) || claim.resourceIds.length !== authority.resourceIds.length ||
      !claim.resourceIds.every(r => authority.resourceIds.includes(r)) ||
      claim.method !== request.method || (claim.intentDigest === null ? claim.method !== 'GET' : !validDigest(claim.intentDigest)) ||
      !Number.isSafeInteger(claim.expiresAt) || claim.expiresAt <= now || claim.expiresAt > now + 65000) return null;
    return claim;
  } catch { return null; }
}

function image(original) {
  if (!exact(original, ['sourceId', 'name', 'type', 'sha256', 'data']) ||
    !/^attachment_[a-f0-9]{64}$/u.test(original.sourceId) ||
    typeof original.name !== 'string' || !original.name || original.name.trim() !== original.name ||
    original.name.length > 240 || /[\u0000-\u001f\u007f<>:"/\\|?*]/u.test(original.name) ||
    !imageType.test(original.type) || !hex.test(original.sha256) ||
    typeof original.data !== 'string' || original.data.length > Math.ceil(maxImage / 3) * 4) return null;
  const bytes = Buffer.from(original.data, 'base64');
  if (!bytes.length || bytes.length > maxImage || bytes.toString('base64') !== original.data ||
    original.sourceId !== 'attachment_' + original.sha256 || sha(bytes) !== original.sha256) return null;
  const { data: _data, ...description } = original;
  return { description, bytes };
}

export function createAgentOrderIntakeV1({ authorityFile, store, create, edit, inspect, calendar, calendarRange, capAtBlockEnd,
  reschedulePreview, progress, delivery, exactSchedule, now = () => new Date() }) {
  const db = store.db;
  // The existing operations DB is also the dispatch fence. The reservation ID
  // uses a distinct prefix; it is not another workflow, order, or receipt store.
  const attemptId = op => 'jso-intake-attempt:' + sha(op);
  const operation = op => db.prepare('SELECT kind,request_digest,response_json FROM operations WHERE operation_id=?').get(op);
  const actor = permit => 'vcp-kaka:' + permit.ownerId;
  const reservation = ({ ownerId, workId, operationId, intentDigest, resourceIds }, binding) => ({
    ownerId, workId, operationId, intentDigest, resourceIds: [...resourceIds].sort(), issuer: sha(binding.publicKeySpki)
  });
  function readback(permit, binding) {
    const claim = operation(attemptId(permit.operationId));
    const row = operation(permit.operationId);
    if (!claim) return row ? decline(409, 'IDEMPOTENCY_KEY_REUSE') : accept({ state: 'not_observed' });
    if (claim.kind !== attemptKind) return decline(409, 'IDEMPOTENCY_KEY_REUSE');
    const { scope, images: expected } = JSON.parse(claim.response_json);
    const attempted = reservation(permit, binding);
    if (claim.request_digest !== digest(scope) || scope.ownerId !== attempted.ownerId ||
      scope.issuer !== attempted.issuer || JSON.stringify(scope.resourceIds) !== JSON.stringify(attempted.resourceIds) ||
      (attempted.intentDigest !== null && (scope.intentDigest !== attempted.intentDigest || scope.workId !== attempted.workId)))
      return decline(409, 'IDEMPOTENCY_KEY_REUSE');
    if (!row) {
      const uploads = db.prepare('SELECT original_name AS name FROM uploads WHERE operation_id=? AND claimed_task_id IS NULL ORDER BY id')
        .all(permit.operationId);
      return accept({ state: 'reconciliation_required', persistedUnclaimedAttachments: uploads.map(x => x.name) });
    }
    const receipt = JSON.parse(row.response_json);
    if (row.kind !== 'business.order.create.v3' || receipt.actor !== actor(permit) ||
        receipt.operationId !== permit.operationId || receipt.ok !== true) return decline(409, 'IDEMPOTENCY_KEY_REUSE');
    const req = db.prepare('SELECT request_lifecycle AS lifecycle FROM requests_v2 WHERE id=? AND source_operation_id=?')
      .get(receipt.requestId, permit.operationId);
    const attachments = db.prepare(`SELECT id,original_name AS name,sha256 FROM uploads
      WHERE operation_id=? AND claimed_task_id=? AND kind='image' ORDER BY claimed_order`).all(permit.operationId, receipt.requestId);
    if (!req || JSON.stringify(attachments.map(({ name, sha256 }) => [name, sha256])) !== JSON.stringify(expected))
      return decline(409, 'RECEIPT_READBACK_UNVERIFIED');
    const scheduled = Boolean(db.prepare('SELECT 1 FROM schedule_item_tasks WHERE task_id=?').get(receipt.requestId));
    return accept({ state: 'created', currentState: req.lifecycle === 'open' ? scheduled ? 'scheduled' : 'pending_schedule' : req.lifecycle,
      operationId: permit.operationId, requestId: receipt.requestId,
      attachments: attachments.map(({ id, name }) => ({ id, name })), receipt });
  }

  function readEdit(p, binding) {
    const row=operation(p.operationId);
    if(!row)return accept({state:'not_observed'});
    if(row.kind!=='business.order.kaka-edit.v1')return decline(409,'IDEMPOTENCY_KEY_REUSE');
    const receipt=JSON.parse(row.response_json);
    const scope=receipt.authority;
    const incoming=reservation(p,binding);
    if(!scope || scope.ownerId!==incoming.ownerId || scope.issuer!==incoming.issuer ||
      JSON.stringify(scope.resourceIds)!==JSON.stringify(incoming.resourceIds) ||
      (incoming.intentDigest!==null&&(scope.workId!==incoming.workId||scope.intentDigest!==incoming.intentDigest)))
      return decline(409,'IDEMPOTENCY_KEY_REUSE');
    if(receipt.ok!==true||receipt.actor!==actor(p)||receipt.operationId!==p.operationId||
      !db.prepare('SELECT 1 FROM requests_v2 WHERE id=?').get(receipt.requestId))return decline(409,'RECEIPT_READBACK_UNVERIFIED');
    const {authority:_authority,...publicReceipt}=receipt;
    return accept({state:'edited',operationId:p.operationId,requestId:receipt.requestId,receipt:publicReceipt});
  }
  function queryObject(url,key) {
    if(url.searchParams.size!==1||url.searchParams.getAll(key).length!==1)return null;
    const json=url.searchParams.get(key);
    try{return json.length<=4096?JSON.parse(json):null;}catch{return null;}
  }

  function withMainSnapshot(task,write=false){
    db.exec(write?'BEGIN IMMEDIATE':'BEGIN DEFERRED');
    try{return task();}catch(err){
      if(err?.status&&typeof err?.code==='string')return decline(err.status,err.code);
      throw err;
    }finally{db.exec('ROLLBACK');}
  }

  return async function handle(request, url, readJson) {
    const binding = readAuthority(authorityFile);
    if (!binding || !store.uploadRoot || !db.prepare('SELECT 1 FROM schema_migrations WHERE version=12').get())
      return decline(404, 'NOT_FOUND');
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket?.remoteAddress) ||
      request.headers.forwarded || request.headers['x-forwarded-for'] ||
      !['GET', 'POST'].includes(request.method)) return decline(403, 'FORBIDDEN');
    const clock = now().getTime();
    const p = proof(request, binding, clock);
    if(!p)return decline(403,'FORBIDDEN');
    const base=intakeRoute+'/'+encodeURIComponent(p.operationId);
    const calendarRead=p.purpose===calendarPurpose;
    const exactPreview=p.purpose===exactPreviewPurpose;
    const exactCommit=p.purpose===exactWritePurpose;
    const inspectRead=p.purpose===inspectPurpose;
    const editing=p.purpose===editPurpose;
    const suggesting=p.purpose===reschedulePurpose;
    const progressRead=p.purpose===progressPurpose;
    const registering=p.purpose===deliveryPurpose;
    const capability=calendarRead||exactPreview?'calendar':exactCommit?'schedule_exact':editing||inspectRead?'edit':suggesting?'reschedule_preview':
      progressRead?'progress':registering?'record_delivery':'create';
    const target=calendarRead?intakeRoute+'/preview_calendar':exactPreview?intakeRoute+'/preview_exact_schedule':exactCommit?base+'/exact_schedule':suggesting?base+'/preview_reschedule':
      progressRead?intakeRoute+'/shooting_progress':registering?base+'/delivery_registration':editing||inspectRead?base+'/edit':base;
    if (!binding.capabilities.includes(capability)||url.pathname!==target||
      (registering!==p.operationId.startsWith('JSO-DELIVERY:'))||
      (exactCommit!==exactScheduleOperation.test(p.operationId))||
      (exactPreview&&p.operationId!=='exact-slot-preview')||
      (calendarRead||exactPreview||inspectRead||suggesting||progressRead ? request.method!=='GET'||!p.intentDigest : Boolean(url.search))) return decline(403, 'FORBIDDEN');
    const bound = () => {
      const current = readAuthority(authorityFile), nowMs = now().getTime();
      return current && current.bindingId === binding.bindingId && current.expiresAt > nowMs && p.expiresAt > nowMs;
    };
    const scopedCatalogue = () => {
      const all = db.prepare('SELECT resource_id FROM scheduling_resources ORDER BY resource_id').all().map(x => x.resource_id);
      return all.length === p.resourceIds.length && all.every(r => p.resourceIds.includes(r));
    };
    if(exactPreview||exactCommit){
      if(!exactSchedule)return decline(404,'NOT_FOUND');
      const send=result=>({status:result.ok?200:result.code==='FORBIDDEN'?403:422,body:result});
      const scope=scopeNote(p,sha(binding.publicKeySpki));
      const note=p.intentDigest===null?scope:scope+':'+workNote(p);
      if(exactCommit&&request.method==='GET'){
        const viewer=createTrustedPrincipal({subjectId:actor(p),role:'viewer',resourceIds:p.resourceIds});
        if(!viewer.ok||!bound())return decline(403,'FORBIDDEN');
        return withMainSnapshot(()=>send(exactSchedule.receipt({operationId:p.operationId,principal:viewer.principal,
          note, matchNote:p.intentDigest!==null})));
      }
      if(!exactPreview&&!/^application\/json(?:\s*;|$)/iu.test(request.headers['content-type']??''))
        return decline(415,'INVALID_CONTENT_TYPE');
      const command=exactPreview?queryObject(url,'query'):await readJson(request,4096);
      if(!command||digest(command)!==p.intentDigest)return decline(409,'INTENT_CHANGED');
      if(!p.resourceIds.includes(command.resourceId)||!bound())return decline(403,'FORBIDDEN');
      if(!exactPreview&&command.operationId!==p.operationId)return decline(409,'INTENT_CHANGED');
      // This role is a local, one-resource argument to the existing canonical
      // acceptance use case. Neither client nor Kaka receives a JSO credential.
      const admitted=createTrustedPrincipal({subjectId:actor(p),role:exactPreview?'viewer':'scheduler',resourceIds:[command.resourceId]});
      if(!admitted.ok)return decline(403,'FORBIDDEN');
      try {
        return send(exactPreview?exactSchedule.prepare({principal:admitted.principal,command,workId:p.workId}):
          exactSchedule.commit({principal:admitted.principal,command,workId:p.workId,note,executionGuard:bound}));
      } catch (e) {
        if(e?.code==='SCHEDULING_QUIESCENCE_HELD')return decline(409,e.code);
        throw e;
      }
    }
    if(calendarRead){
      const rangeRead=p.operationId==='calendar-range';
      const preview=rangeRead?calendarRange:calendar;
      if(typeof preview!=='function')return decline(404,'NOT_FOUND');
      const command=queryObject(url,'query');
      if(!command||digest(command)!==p.intentDigest)return decline(409,'INTENT_CHANGED');
      if(!p.resourceIds.includes(command.resourceId))return decline(403,'FORBIDDEN');
      const viewer=createTrustedPrincipal({subjectId:actor(p),role:'viewer',resourceIds:[command.resourceId]});
      if(!viewer.ok)return decline(403,'FORBIDDEN');
      const result=preview({principal:viewer.principal,command,capAtBlockEnd});
      return {status:result.ok?200:result.code==='FORBIDDEN'?403:422,body:result};
    }
    if(suggesting||progressRead){
      const command=queryObject(url,'query');
      if(!command||digest(command)!==p.intentDigest)return decline(409,'INTENT_CHANGED');
      if(suggesting&&(typeof reschedulePreview!=='function'||command.operationId!==p.operationId||
        !p.resourceIds.includes(command.resourceId)))return decline(403,'FORBIDDEN');
      if(progressRead&&(!exact(command,['requestId'])||typeof command.requestId!=='string'||!orderKey.test(command.requestId)||
        typeof progress!=='function'))return decline(422,'INVALID_REQUEST');
      const viewer=createTrustedPrincipal({subjectId:actor(p),role:'viewer',
        resourceIds:suggesting?[command.resourceId]:p.resourceIds});
      if(!viewer.ok)return decline(403,'FORBIDDEN');
      if(suggesting){
        try{
          const result=reschedulePreview({principal:viewer.principal,command});
          return {status:result.ok?200:422,body:result};
        }catch(e){
          if(e?.code==='SCHEDULING_QUIESCENCE_HELD')return decline(409,e.code);
          throw e;
        }
      }
      return withMainSnapshot(()=>{
        const result=progress({principal:viewer.principal,command});
        if(!result.ok)return {status:404,body:result};
        return {status:200,body:{...result,delivery:delivery?.confirmedPaths(command.requestId)??{state:'not_verified'}}};
      });
    }
    if (!scopedCatalogue()) return decline(403, 'RESOURCE_SCOPE_CHANGED');
    if(registering){
      if(!delivery)return decline(404,'STUDIO_DELIVERY_UNAVAILABLE');
      if(!deliveryOperation.test(p.operationId))return decline(422,'INVALID_REQUEST');
      const scope=reservation(p,binding);
      if(request.method==='GET')return withMainSnapshot(()=>({status:200,body:delivery.recordReceipt(scope,p.intentDigest!==null)}));
      if(!/^application\/json(?:\s*;|$)/iu.test(request.headers['content-type']??''))return decline(415,'INVALID_CONTENT_TYPE');
      const command=await readJson(request,4096);
      if(!exact(command,['operationId','orderId','sku','color','version','path'])||command.operationId!==p.operationId||
        typeof command.orderId!=='string'||!orderKey.test(command.orderId)||!field(command.sku,120)||!field(command.color,60)||
        !Number.isSafeInteger(command.version)||command.version<1||command.version>999||!field(command.path,1000))
        return decline(422,'INVALID_REQUEST');
      if(digest(command)!==p.intentDigest)return decline(409,'INTENT_CHANGED');
      return withMainSnapshot(()=>{
        if(!bound()||!scopedCatalogue())return decline(403,'FORBIDDEN');
        if(schedulingOperationIdOwnersV1(db,p.operationId).length)return decline(409,'IDEMPOTENCY_KEY_REUSE');
        return {status:200,body:delivery.recordConfirmedPath({scope,command})};
      },true);
    }
    if(inspectRead){
      if(typeof inspect!=='function')return decline(404,'NOT_FOUND');
      const command=queryObject(url,'query');
      if(!exact(command,['requestId'])||typeof command.requestId!=='string'||!id.test(command.requestId)||
        digest(command)!==p.intentDigest)return decline(422,'INVALID_REQUEST');
      const result=inspect(command.requestId);
      return {status:result.ok?200:result.code==='REQUEST_NOT_FOUND'?404:409,body:result};
    }
    if(editing){
      if(typeof edit!=='function')return decline(404,'NOT_FOUND');
      if(request.method==='GET')return readEdit(p,binding);
      if(!/^application\/json(?:\s*;|$)/iu.test(request.headers['content-type']??''))return decline(415,'INVALID_CONTENT_TYPE');
      const command=await readJson(request,4096);
      if(!validPendingOrderEdit(command)||command.operationId!==p.operationId)return decline(422,'INVALID_REQUEST');
      if(digest(command)!==p.intentDigest)return decline(409,'INTENT_CHANGED');
      if(!bound()||!scopedCatalogue())return decline(403,'FORBIDDEN');
      if(operation(attemptId(p.operationId)))return decline(409,'IDEMPOTENCY_KEY_REUSE');
      // A limited edit and its receipt are one canonical SQLite commit. No
      // upload or other independent effect requires a second attempt record.
      const result=edit({command,actorId:actor(p),operationId:p.operationId,resourceIds:p.resourceIds,authority:reservation(p,binding)});
      return result.ok?readEdit(p,binding):decline(409,result.code);
    }
    if (request.method === 'GET') return readback(p, binding);
    if (!/^application\/json(?:\s*;|$)/iu.test(request.headers['content-type'] ?? '')) return decline(415, 'INVALID_CONTENT_TYPE');
    const input = await readJson(request, maxIntakeBody);
    const { submission, images } = input ?? {};
    if (!exact(input, ['submission', 'images']) || !validateV3Submission(submission).ok || !validV3FlatOrder(submission) ||
        submission.operationId !== p.operationId || submission.uploadIds.length || Object.hasOwn(submission, 'heroAssetId') ||
        !Array.isArray(images) || !images.length || images.length > 10) return decline(422, 'INVALID_REQUEST');
    const originals = images.map(image);
    if (originals.some(x => !x) || originals.reduce((n, x) => n + x.bytes.length, 0) > maxImages ||
      new Set(originals.map(x => x.description.sourceId)).size !== originals.length)
      return decline(422, 'ORIGINAL_IMAGE_MISMATCH');
    const descriptions = originals.map(x => x.description);
    if (digest({ submission, images: descriptions }) !== p.intentDigest) return decline(409, 'INTENT_CHANGED');
    if (!bound() || !scopedCatalogue()) return decline(403, 'FORBIDDEN');

    // No await after the fence: neither concurrent callers nor a refreshed
    // principal can slip in before this single dispatch claim.
    let revisions;
    try {
      db.exec('BEGIN IMMEDIATE');
      const observed = readback(p, binding);
      if (!observed.body.ok || observed.body.state !== 'not_observed') {
        db.exec('COMMIT');
        return observed;
      }
      if ([p.operationId, attemptId(p.operationId)].some(key => schedulingOperationIdOwnersV1(db, key).length) ||
          db.prepare('SELECT 1 FROM uploads WHERE operation_id=?').get(p.operationId)) {
        db.exec('ROLLBACK'); return decline(409, 'IDEMPOTENCY_KEY_REUSE');
      }
      const r = db.prepare('SELECT schedule_revision,projection_revision FROM revision_counters WHERE id=1').get();
      if (!r) { db.exec('ROLLBACK'); return decline(409, 'SCHEDULING_REVISION_UNAVAILABLE'); }
      revisions = { expectedScheduleRevision: r.schedule_revision, expectedProjectionRevision: r.projection_revision };
      const original = reservation(p, binding);
      db.prepare('INSERT INTO operations(operation_id,kind,request_digest,response_json,created_at) VALUES(?,?,?,?,?)')
        .run(attemptId(p.operationId), attemptKind, digest(original),
          JSON.stringify({ scope: original, images: descriptions.map(x => [x.name, x.sha256]) }), now().toISOString());
      db.exec('COMMIT');
    } catch (e) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw e;
    }
    const uploadIds = [];
    for (const { description, bytes } of originals) {
      if (!bound()) return decline(403, 'FORBIDDEN', {previousUploads: uploadIds.length});
      const result = store.saveUpload({ operationId: p.operationId, originalName: description.name,
        contentType: description.type, kind: 'image', buffer: bytes,
        role: 'jso-agent-intake', deduplicate: true, requireUnsubmittedOperation: true });
      if (!result.ok || result.upload.name !== description.name || result.upload.sha256 !== description.sha256)
        return decline(409, 'ATTACHMENT_UPLOAD_UNCONFIRMED', { previousUploads: uploadIds.length });
      uploadIds.push(result.upload.id);
    }
    if (!bound() || !scopedCatalogue()) return decline(403, 'FORBIDDEN', {previousUploads: uploadIds.length});
    const result = create({ command: { submission: { ...submission, uploadIds }, ...revisions },
      actorId: actor(p), operationId: p.operationId, resourceIds: p.resourceIds });
    if (!result.ok) return decline(409, result.code, { previousUploads: uploadIds.length });
    return readback(p, binding);
  };
}
