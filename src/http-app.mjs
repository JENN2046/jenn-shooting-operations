import {createAgentOrderIntakeV1,intakeRoute} from './agent-order-intake-v1.mjs';
import {studioAuthorityRoute} from './studio-coordination-submit.mjs';
import { readStudioAvailability, readStudioAvailabilityRange, readStudioOvertimePrecheck } from './studio-coordination-read.mjs';
import {readPublicSchedulingBoard} from './scheduling-board-read-model.mjs';
import { businessRoute, businessHttpStatus, safeBusinessException } from './business-http-v1.mjs';
import { createReadStream, openSync, closeSync, fstatSync, readFileSync, constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuthorizer } from './auth.mjs';
import { authorizeCapability, validateTrustedPrincipal } from './authorization-v2.mjs';
import { validateKioskRunEvent } from './kiosk-contract-validator-v2.mjs';
import { mapSchedulingDecisionHttpResult } from './scheduling-http-result-v2.mjs';
import {
  mapKioskCurrentHttpResult,
  mapKioskRunEventHttpResult,
} from './kiosk-http-result-v2.mjs';
import { createWriteAdmissionControl } from './write-admission-v1.mjs';

const PUBLIC_ROOT = fileURLToPath(new URL('../public/', import.meta.url));
const STATIC = new Map([
  ['/', 'board.html'],
  ['/board', 'board.html'],
  ['/studio-coordination.js', 'studio-coordination.js'],
  ['/studio-scope-fidelity.js', 'studio-scope-fidelity.js'],
  ['/studio-query-restrictions.js', 'studio-query-restrictions.js'],
  ['/studio-coordination.css', 'studio-coordination.css'],
  ['/manage', 'manage.html'],
  ...['today','orders','schedule','field','settings'].map(page => ['/manage/' + page,'manage.html']),
  ['/references.js', 'references.js'],
  ['/board-model.js', 'board-model.js'],
  ['/manage.js', 'manage.js'],
  ['/studio-owner.js','studio-owner.js'],
  ['/browser-session.js','browser-session.js'],
  ['/manage.css', 'manage.css'],
  ['/jso-graphite.css','jso-graphite.css'],
  ['/jso-owner-night-sky.js','jso-owner-night-sky.js'],
  ['/jso-mobile-glass.js','jso-mobile-glass.js'],
  ['/board-visitor.css', 'board-visitor.css'],
  ['/board-fonts/xihei.ttf', 'board-fonts/xihei.ttf'],
  ...['chill.ttf','ipa.ttf','ipa-license.txt','chill-license.txt'].map(name => ['/board-fonts/' + name,'board-fonts/' + name]),
  ['/submit', 'submit.html'],
  ['/submit/print', 'submit-print.html'],
  ['/submit/video', 'submit-video.html'],
  ['/kiosk', 'kiosk.html'],
  ['/app.css', 'app.css'],
  ['/kiosk.css', 'kiosk.css'],
  ['/common.js', 'common.js'],
  ['/board.js', 'board.js'],
  ['/submit.js', 'submit.js'],
  ['/kiosk.js', 'kiosk.js'],
  ['/kiosk-online-v3.js', 'kiosk-online-v3.js'],
  ['/kiosk-control-lock.js', 'kiosk-control-lock.js'],
  ['/kiosk-device-identity-v1.js', 'kiosk-device-identity-v1.js'],
  ['/kiosk-offline-queue-v2.js', 'kiosk-offline-queue-v2.js'],
  ['/kiosk-queue-protocol-v3.js', 'kiosk-queue-protocol-v3.js'],
]);
const TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.ttf', 'font/ttf'],
  ['.txt','text/plain; charset=utf-8'],
]);

function securityHeaders(response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(body);
}

function sendMapped(response, mapped, headers = {}) {
  if (mapped.body === null) {
    response.writeHead(mapped.status, { 'Cache-Control': 'no-store', ...headers });
    response.end();
    return;
  }
  const body = JSON.stringify(mapped.body);
  response.writeHead(mapped.status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(body);
}

function kioskFailure(code) {
  return mapKioskRunEventHttpResult({ ok: false, code });
}

function kioskAuthHeaders(kiosk, code) {
  if (!['UNAUTHENTICATED', 'AUTH_NOT_CONFIGURED'].includes(code)) return {};
  const challenge = kiosk?.authenticationChallenge;
  return typeof challenge === 'string' && challenge.length > 0
    ? { 'WWW-Authenticate': challenge }
    : {};
}

const KIOSK_CURRENT_FAILURE_CODES = Object.freeze({
  INVALID_REQUEST: 'INVALID_REQUEST',
  INVALID_RESOURCE_ID: 'INVALID_REQUEST',
  RESOURCE_ID_REQUIRED: 'INVALID_REQUEST',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  AUTH_NOT_CONFIGURED: 'AUTH_NOT_CONFIGURED',
  INVALID_TRUSTED_PRINCIPAL: 'UNAUTHENTICATED',
  PRINCIPAL_CAPABILITY_MISMATCH: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  RESOURCE_FORBIDDEN: 'FORBIDDEN',
  RESOURCE_NOT_FOUND: 'RESOURCE_NOT_FOUND',
  MULTIPLE_ACTIVE_RUNS: 'MULTIPLE_ACTIVE_RUNS',
  MULTIPLE_CURRENT_CANDIDATES: 'MULTIPLE_CURRENT_CANDIDATES',
  MULTIPLE_NEXT_CANDIDATES: 'MULTIPLE_NEXT_CANDIDATES',
  STORE_BUSY: 'STORE_BUSY',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
});

function mapKioskCurrentFailure(value) {
  const publicCode = value?.ok === false ? KIOSK_CURRENT_FAILURE_CODES[value.code] : undefined;
  return kioskFailure(publicCode ?? 'INTERNAL_ERROR');
}

function validIdentifier(value) {
  return typeof value === 'string'
    && [...value].length <= 160
    && /^\S(?:[\s\S]*\S)?$/u.test(value);
}

function readOnlyResourceId(url) {
  const entries = [...url.searchParams.entries()];
  if (entries.length !== 1 || entries[0][0] !== 'resourceId' || !validIdentifier(entries[0][1])) {
    return null;
  }
  return entries[0][1];
}

async function authenticateKiosk(kiosk, request) {
  if (!kiosk || typeof kiosk.authenticate !== 'function') {
    return { ok: false, code: 'AUTH_NOT_CONFIGURED' };
  }
  let principal;
  try {
    principal = await kiosk.authenticate(request);
  } catch (error) {
    return {
      ok: false,
      code: error?.code === 'KIOSK_AUTH_OVERLOADED'
        ? 'SERVICE_UNAVAILABLE'
        : 'UNAUTHENTICATED',
    };
  }
  return validateTrustedPrincipal(principal).ok
    ? { ok: true, principal }
    : { ok: false, code: 'UNAUTHENTICATED' };
}

async function authenticateScheduling(scheduling, request) {
  if (!scheduling || typeof scheduling.authenticate !== 'function') {
    return { ok: false, code: 'AUTH_NOT_CONFIGURED' };
  }
  let principal;
  try {
    principal = await scheduling.authenticate(request);
  } catch {
    return { ok: false, code: 'UNAUTHENTICATED' };
  }
  if (!validateTrustedPrincipal(principal).ok) {
    return { ok: false, code: 'UNAUTHENTICATED' };
  }
  if (!['scheduler', 'administrator'].includes(principal.role)) {
    return { ok: false, code: 'FORBIDDEN' };
  }
  return { ok: true, principal };
}

function readProjectionCondition(request) {
  const candidate = request.headers['if-none-match'];
  if (candidate === undefined) return { ok: true, candidate: null };
  if (typeof candidate !== 'string') return { ok: false };
  const match = /^"projection-(0|[1-9]\d*)"$/u.exec(candidate);
  if (!match || BigInt(match[1]) > BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false };
  return { ok: true, candidate };
}

function conditionalProjection(candidate, dto) {
  const etag = `"projection-${dto.projectionRevision}"`;
  return {
    ok: true,
    etag,
    mapped: mapKioskCurrentHttpResult(dto, { unchanged: candidate === etag }),
  };
}

async function readJson(request, limit = 64 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error('request body too large');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('invalid JSON');
    error.status = 400;
    throw error;
  }
}

async function readBuffer(request, limit) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error('request body too large');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function serveStatic(response, file) {
  const path = join(PUBLIC_ROOT, file);
  const info = await stat(path);
  response.writeHead(200, {
    'Content-Type': TYPES.get(extname(path)) || 'application/octet-stream',
    'Content-Length': info.size,
    'Cache-Control': file.endsWith('.html') ? 'no-store' : 'public, max-age=300',
  });
  createReadStream(path).pipe(response);
}

function requireRole(authorize, request, response, role) {
  const auth = authorize(request, role);
  if (!auth.allowed) {
    sendJson(response, 401, {
      ok: false,
      code: auth.configured ? 'UNAUTHORIZED' : 'AUTH_NOT_CONFIGURED',
    });
    return null;
  }
  return auth;
}

function serveReferenceImage(store,uploadId,response) {
        const asset=store.db.prepare('SELECT * FROM uploads WHERE id=?').get(uploadId);
        if(!store.uploadRoot||!asset?.stored_name||!/^([a-f0-9]{64})\.(jpg|png|webp|gif|heic)$/u.test(asset.stored_name))return sendJson(response,404,{ok:false,code:'REFERENCE_NOT_FOUND'});
        let fd;
        try{
          fd=openSync(join(store.uploadRoot,asset.stored_name),constants.O_RDONLY|constants.O_NOFOLLOW);
          const st=fstatSync(fd);if(!st.isFile()||st.size!==asset.size||st.size>12*1024*1024)throw new Error('REFERENCE_INVALID');
          const bytes=readFileSync(fd);if(createHash('sha256').update(bytes).digest('hex')!==asset.sha256)throw new Error('REFERENCE_INVALID');
          response.writeHead(200,{'Content-Type':asset.content_type,'Content-Length':bytes.length,'Cache-Control':'no-store'});return response.end(bytes);
        }catch{return sendJson(response,404,{ok:false,code:'REFERENCE_NOT_FOUND'});}finally{if(fd!==undefined)closeSync(fd);}
}

export function createHttpApp({
  store,
  tokens = {},
  kiosk = null,
  kioskOnline = null,
  scheduling = null,
  conversationBoundary = null,
  kakaBoardRuntime = null,
  browserSessionRuntime = null,
  jsoOrderIntakeAuthorityFile = null,
  ownerField = null,
  publicBoardEnabled = false,
  studioCoordinationEnabled = false,
  studioCoordinationRuntime = null,
  studioShootingRuntime = null,
  closedStudioAuthority = null,
  studioClock = Date.now,
  studioCapBufferAtBlockEnd = false,
  studioOvertimePreview = false,
  writeAdmissionMode = 'enabled',
  writeAdmissionControl,
}) {
  if(typeof publicBoardEnabled!=='boolean')throw new TypeError('public board flag must be boolean');
  const authorize = createAuthorizer(tokens);
  const storeAdmission = store?.writeAdmissionControl;
  const kioskWrites = typeof kiosk?.applyRunEvent === 'function';
  const schedulingWrites = ['decideProposal','manage','generateProposal','reschedule'].some(name => typeof scheduling?.[name] === 'function');
  const kioskAdmission = kiosk?.writeAdmissionControl;
  if(kioskOnline&&(!kioskOnline.writeAdmissionControl||kioskOnline.version!==3))throw new TypeError('valid online kiosk admission required');
  const schedulingAdmission = scheduling?.writeAdmissionControl;

  if (kioskWrites && kioskAdmission === undefined) {
    throw new TypeError('write-capable kiosk must expose write admission control');
  }
  if (schedulingWrites && schedulingAdmission === undefined) {
    throw new TypeError('write-capable scheduling must expose write admission control');
  }

  const suppliedControls = [
    storeAdmission,
    kioskAdmission,
    kioskOnline?.writeAdmissionControl,
    schedulingAdmission,
    writeAdmissionControl,
  ].filter(control => control !== undefined);
  const admission = suppliedControls[0]
    ?? createWriteAdmissionControl({ initialMode: writeAdmissionMode });

  if (suppliedControls.some(control => control !== admission)) {
    throw new TypeError('all write-capable surfaces must share admission control');
  }
  if (typeof admission?.isDisabled !== 'function'
      || typeof admission?.status !== 'function') {
    throw new TypeError('valid write admission control is required');
  }

  const orderIntake = jsoOrderIntakeAuthorityFile && typeof scheduling?.createOrderFromIntake === 'function'
    ? createAgentOrderIntakeV1({authorityFile:jsoOrderIntakeAuthorityFile,store,create:scheduling.createOrderFromIntake,
        edit:scheduling.editOrderFromIntake,inspect:scheduling.inspectPendingOrder,calendar:scheduling.agentService?.previewRequestedWindow,
        calendarRange:scheduling.agentService?.readCalendarRange,
        exactSchedule:scheduling.agentService?.exactSchedule,
        reschedulePreview:scheduling.agentService?.previewRescheduleSuggestion?.bind(scheduling.agentService),
        progress:scheduling.agentService?.readShootingProgress,delivery:studioShootingRuntime?.agentDelivery,
        capAtBlockEnd:studioCapBufferAtBlockEnd}) : null;
  return async function app(request, response) {
    securityHeaders(response);
    const url = new URL(request.url, 'http://local.invalid');
    try {
      if(closedStudioAuthority&&url.pathname===studioAuthorityRoute)
        return await closedStudioAuthority(request,response,url);
      if(browserSessionRuntime&&await browserSessionRuntime.handle(request,response,url))return;
      if(!browserSessionRuntime&&request.method==='GET'&&url.pathname==='/api/v3/session')return sendJson(response,200,{ok:true,enabled:false,authenticated:false});
      let cookieWriteGuard=null;
      const revalidateCookieWrite=()=>{if(!cookieWriteGuard)return true;const next=browserSessionRuntime.checkWrite(request);if(!next.ok||next.sid!==cookieWriteGuard.sid){sendJson(response,next.status??401,{ok:false,code:next.code??'SESSION_CONTEXT_CHANGED'});return false;}return true;};
      if(browserSessionRuntime&&browserSessionRuntime.hasCookie(request)&&/^\/api\/v[23]\/(?:business|field|proposals)\//u.test(url.pathname)&&!['GET','HEAD','OPTIONS'].includes(request.method)){
        const guard=browserSessionRuntime.checkWrite(request);if(!guard.ok)return sendJson(response,guard.status,{ok:false,code:guard.code});cookieWriteGuard=guard;
      }
      if (admission.isDisabled()
          && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        return sendJson(response, 503, {
          ok: false,
          code: 'WRITE_ADMISSION_DISABLED',
        });
      }

      if(url.pathname.startsWith(intakeRoute+'/')){
        if(!orderIntake)return sendJson(response,404,{ok:false,code:'NOT_FOUND'});
        const result=await orderIntake(request,url,readJson);
        return sendJson(response,result.status,result.body);
      }
      if(kakaBoardRuntime&&await kakaBoardRuntime.handle(request,response,url))return;
      if(kakaBoardRuntime&&request.method==='GET'&&(!url.search||url.search==='?v=r1a')){
        const view = new Map([['/kaka-board','kaka-board.html'],['/kaka-board.js','kaka-board.js'],['/kaka-board.css','kaka-board.css']]).get(url.pathname);
        if(view)return serveStatic(response,view);
      }

      if (conversationBoundary && url.pathname.startsWith('/api/v2/agent/')) {
        return await conversationBoundary.handler(request, response);
      }

      if (request.method === 'GET' && url.pathname === '/healthz') {
        response.setHeader('X-Write-Admission', admission.status().mode);
        return sendJson(response, 200, { ok: true, service: 'jenn-shooting-operations' });
      }

      const schema12=Boolean(store.db?.prepare('SELECT 1 FROM schema_migrations WHERE version=12').get());
      if(request.method==='GET'&&url.pathname==='/api/client-profile')return sendJson(response,200,{ok:true,protocolVersion:schema12?3:1,...(schema12&&studioShootingRuntime?{studioShooting:true}:{}),...(schema12&&publicBoardEnabled?{publicBoard:true,...(studioCoordinationRuntime?.recoveryOnly?{studioCoordinationDecision:true}:studioCoordinationEnabled?{studioCoordination:true,...(studioCoordinationRuntime?{studioCoordinationSubmit:true,...(studioCoordinationRuntime.decisionsEnabled?{studioCoordinationDecision:true}:{})}:{})}:{})}:{})});
      if(schema12&&request.method==='GET'&&url.pathname==='/kiosk'&&kioskOnline)return serveStatic(response,'kiosk-online-v3.html');
      if(schema12&&request.method==='GET'&&['/submit','/submit/print','/submit/video','/kiosk'].includes(url.pathname))return serveStatic(response,'unavailable.html');
      if (request.method === 'GET' && STATIC.has(url.pathname)) {
        if (url.pathname === '/kiosk' && typeof kiosk?.authenticationChallenge === 'string') {
          const authenticated = await authenticateKiosk(kiosk, request);
          if (!authenticated.ok) {
            return sendMapped(
              response,
              kioskFailure(authenticated.code),
              kioskAuthHeaders(kiosk, authenticated.code),
            );
          }
        }
        return serveStatic(response, STATIC.get(url.pathname));
      }

      if ((url.pathname.startsWith('/api/v2/') || ['/api/v1/snapshot','/api/v1/requests','/api/v1/uploads'].includes(url.pathname))
        && store.db?.prepare('SELECT 1 FROM schema_migrations WHERE version=12').get()) {
        return sendJson(response, 409, {ok:false,code:'CLIENT_PROTOCOL_UPGRADE_REQUIRED',requiredVersion:3});
      }
      if(url.pathname.startsWith('/api/v3/field/')){
        if(!ownerField)return sendJson(response,404,{ok:false,code:'NOT_FOUND'});
        if(!schema12)return sendJson(response,409,{ok:false,code:'CLIENT_PROTOCOL_UPGRADE_REQUIRED'});
        if(url.search)return sendJson(response,400,{ok:false,code:'INVALID_REQUEST'});
        const identity=ownerField.authenticate(request);if(!identity)return sendJson(response,401,{ok:false,code:'SESSION_REQUIRED'});
        if(request.method==='GET'&&url.pathname==='/api/v3/field/identity')return sendJson(response,200,ownerField.identity(identity));
        if(!ownerField.binding(identity,request))return sendJson(response,409,{ok:false,code:'FIELD_CONTEXT_CHANGED'});
        let result;
        if(request.method==='GET'&&url.pathname==='/api/v3/field/day')result=ownerField.day(identity);
        else if(request.method==='POST'&&url.pathname==='/api/v3/field/events'){const command=await readJson(request);if(!revalidateCookieWrite())return;result=ownerField.record(identity,command);}
        else {const receipt=request.method==='GET'&&/^\/api\/v3\/field\/events\/([A-Za-z0-9][A-Za-z0-9._:-]{7,127})$/u.exec(url.pathname);if(!receipt)return sendJson(response,404,{ok:false,code:'NOT_FOUND'});result=ownerField.receipt(identity,receipt[1]);}
        const internal=result?.ok!==true&&(['RUN_EVENT_WRITE_FAILED','INTERNAL_ERROR'].includes(result?.code)||/^(?:ERR|SQLITE)(?:_|$)/u.test(result?.code??''));
        return sendJson(response,internal?500:businessHttpStatus(result),result);
      }
      if(url.pathname.startsWith('/api/v3/kiosk/')){
        if(!schema12)return sendJson(response,409,{ok:false,code:'CLIENT_PROTOCOL_UPGRADE_REQUIRED',requiredSchema:12});
        if(!kioskOnline)return sendJson(response,503,{ok:false,code:'KIOSK_ONLINE_DISABLED'});
        if([...url.searchParams].length)return sendJson(response,400,{ok:false,code:'INVALID_REQUEST'});
        const identity=await kioskOnline.authenticate(request);
        if(!identity)return sendJson(response,401,{ok:false,code:'UNAUTHENTICATED'});
        let result;
        if(request.method==='GET'&&url.pathname==='/api/v3/kiosk/identity')result=kioskOnline.identity(identity);
        else if(request.method==='GET'&&url.pathname==='/api/v3/kiosk/day')result=kioskOnline.day(identity);
        else if(request.method==='POST'&&url.pathname==='/api/v3/kiosk/events')result=kioskOnline.record(identity,await readJson(request));
        else {
          const receipt=request.method==='GET'&&/^\/api\/v3\/kiosk\/events\/([^/]+)$/u.exec(url.pathname);
          if(receipt){
            let eventId;
            try{eventId=decodeURIComponent(receipt[1]);}catch{return sendJson(response,400,{ok:false,code:'INVALID_REQUEST'});}
            if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/u.test(eventId))return sendJson(response,400,{ok:false,code:'INVALID_REQUEST'});
            result=kioskOnline.receipt(identity,eventId);
          }
          else return sendJson(response,404,{ok:false,code:'NOT_FOUND'});
        }
        // Storage/internal failures are not definitive business refusals: keep the client's original command for reconciliation.
        const internalFailure=result?.ok!==true&&(['RUN_EVENT_WRITE_FAILED','INTERNAL_ERROR'].includes(result?.code)||/^(?:ERR|SQLITE)(?:_|$)/u.test(result?.code??''));
        return sendJson(response,internalFailure?500:businessHttpStatus(result),result);
      }
      if (request.method === 'GET' && url.pathname === '/api/v1/snapshot') {
        return sendJson(response, 200, { ok: true, snapshot: store.getSnapshot() });
      }

      if (request.method === 'GET' && url.pathname === '/api/v2/kiosk/identity') {
        const authenticated = await authenticateKiosk(kiosk, request);
        if (!authenticated.ok) {
          return sendMapped(
            response,
            kioskFailure(authenticated.code),
            kioskAuthHeaders(kiosk, authenticated.code),
          );
        }
        if (!validIdentifier(kiosk?.deviceId)
            || typeof kiosk?.authorizeDeviceId !== 'function') {
          return sendMapped(response, kioskFailure('SERVICE_UNAVAILABLE'));
        }
        if (!kiosk.authorizeDeviceId({
          principal: authenticated.principal,
          deviceId: kiosk.deviceId,
        })) {
          return sendMapped(response, kioskFailure('FORBIDDEN'));
        }
        return sendJson(response, 200, {
          schemaVersion: 1,
          deviceId: kiosk.deviceId,
        });
      }

      if (request.method === 'GET' && (
        url.pathname === '/api/v2/kiosk/current'
        || url.pathname === '/api/v2/updates'
      )) {
        const resourceId = readOnlyResourceId(url);
        if (resourceId === null) return sendMapped(response, kioskFailure('INVALID_REQUEST'));
        const condition = readProjectionCondition(request);
        if (!condition.ok) return sendMapped(response, kioskFailure('INVALID_REQUEST'));
        const authenticated = await authenticateKiosk(kiosk, request);
        if (!authenticated.ok) {
          return sendMapped(
            response,
            kioskFailure(authenticated.code),
            kioskAuthHeaders(kiosk, authenticated.code),
          );
        }
        const authorization = authorizeCapability({
          principal: authenticated.principal,
          capability: 'readSchedule',
          resourceId,
        });
        if (!authorization.allowed) return sendMapped(response, kioskFailure('FORBIDDEN'));
        if (typeof kiosk.readCurrent !== 'function') {
          return sendMapped(response, kioskFailure('SERVICE_UNAVAILABLE'));
        }
        let result;
        try {
          result = await kiosk.readCurrent({ principal: authenticated.principal, resourceId });
        } catch {
          return sendMapped(response, kioskFailure('INTERNAL_ERROR'));
        }
        if (!result || result.ok !== true) {
          return sendMapped(response, mapKioskCurrentFailure(result));
        }
        const mapped = mapKioskCurrentHttpResult(result.dto);
        if (mapped.status !== 200) return sendMapped(response, mapped);
        const conditional = conditionalProjection(condition.candidate, mapped.body);
        return sendMapped(response, conditional.mapped, { ETag: conditional.etag });
      }

      const kioskEventRoute = request.method === 'POST'
        ? /^\/api\/v2\/schedule-items\/([^/]+)\/events$/u.exec(url.pathname)
        : null;
      if (kioskEventRoute) {
        const authenticated = await authenticateKiosk(kiosk, request);
        if (!authenticated.ok) {
          return sendMapped(
            response,
            kioskFailure(authenticated.code),
            kioskAuthHeaders(kiosk, authenticated.code),
          );
        }
        if (!authenticated.principal.capabilities.submitRunEvent) {
          return sendMapped(response, kioskFailure('FORBIDDEN'));
        }
        if ([...url.searchParams].length !== 0) {
          kiosk.rejectRunEvent?.({ principal: authenticated.principal });
          return sendMapped(response, kioskFailure('INVALID_REQUEST'));
        }
        let scheduleItemId;
        try {
          scheduleItemId = decodeURIComponent(kioskEventRoute[1]);
        } catch {
          kiosk.rejectRunEvent?.({ principal: authenticated.principal });
          return sendMapped(response, kioskFailure('INVALID_REQUEST'));
        }
        if (!validIdentifier(scheduleItemId)) {
          kiosk.rejectRunEvent?.({ principal: authenticated.principal });
          return sendMapped(response, kioskFailure('INVALID_REQUEST'));
        }
        let command;
        try {
          command = await readJson(request);
        } catch (error) {
          kiosk.rejectRunEvent?.({ principal: authenticated.principal });
          return sendMapped(response, kioskFailure(
            error?.message === 'invalid JSON' ? 'INVALID_JSON' : 'INVALID_REQUEST',
          ));
        }
        if (!validateKioskRunEvent(command).ok) {
          kiosk.rejectRunEvent?.({ principal: authenticated.principal });
          return sendMapped(response, kioskFailure('INVALID_RUN_EVENT_COMMAND'));
        }
        if (typeof kiosk.authorizeDeviceId === 'function'
            && !kiosk.authorizeDeviceId({
              principal: authenticated.principal,
              deviceId: command.deviceId,
            })) {
          kiosk.rejectRunEvent?.({ principal: authenticated.principal });
          return sendMapped(response, kioskFailure('FORBIDDEN'));
        }
        if (command.scheduleItemId !== scheduleItemId) {
          kiosk.rejectRunEvent?.({ principal: authenticated.principal });
          return sendMapped(response, kioskFailure('SCHEDULE_ITEM_ID_MISMATCH'));
        }
        if (typeof kiosk.applyRunEvent !== 'function') {
          kiosk.rejectRunEvent?.({ principal: authenticated.principal });
          return sendMapped(response, kioskFailure('SERVICE_UNAVAILABLE'));
        }
        let result;
        try {
          result = await kiosk.applyRunEvent({ command, principal: authenticated.principal });
        } catch {
          return sendMapped(response, kioskFailure('INTERNAL_ERROR'));
        }
        return sendMapped(response, mapKioskRunEventHttpResult(result));
      }

      const studioAuth={

          agent:scheduling?.agentService,
          createOrder:input=>scheduling?.createOrder?.(input),
          authenticateOwner:async req=>(await authenticateScheduling(scheduling,req)).principal,
          isCurrentOwner:(principal,write)=>{
            if(admission.isDisabled()&&write)return false;
            if(!browserSessionRuntime?.hasCookie(request))return true;
            if(write){const guard=browserSessionRuntime.checkWrite(request);
              return guard.ok&&guard.sid===cookieWriteGuard?.sid&&guard.principal.subjectId===principal.subjectId;}
            const live=browserSessionRuntime.authenticate(request);
            return live?.subjectId===principal.subjectId&&live?.role===principal.role;
          }
        };
      if(studioShootingRuntime&&schema12&&await studioShootingRuntime.handle(request,response,url,studioAuth))return;
      if(studioCoordinationEnabled&&studioCoordinationRuntime&&publicBoardEnabled&&schema12&&
        await studioCoordinationRuntime.handle(request,response,url,studioAuth))return;

      if(url.pathname.startsWith('/api/v3/studio-coordination/')){
        if(studioCoordinationRuntime?.recoveryOnly||!studioCoordinationEnabled||!publicBoardEnabled||!schema12)return sendJson(response,404,{ok:false,code:'NOT_FOUND'});
        if(url.pathname==='/api/v3/studio-coordination/availability'&&request.method==='GET'){
          const q=url.searchParams;
          const args=['date','band','duration',...(q.has('startsAt')?['startsAt']:[])];
          if(q.size!==args.length||!args.every(k=>q.getAll(k).length===1)||!/^\d{1,3}$/.test(q.get('duration')||''))
            return sendJson(response,400,{ok:false,code:'STUDIO_INPUT_INVALID'});
          const result=readStudioAvailability(store.db,{date:q.get('date'),band:q.get('band'),duration:Number(q.get('duration')),startsAt:q.get('startsAt')??undefined},studioClock(),{capAtBlockEnd:studioCapBufferAtBlockEnd,explainOvertime:studioOvertimePreview});
          return sendJson(response,result.ok?200:result.code==='STUDIO_AVAILABILITY_UNKNOWN'?503:400,result);
        }
        if(url.pathname==='/api/v3/studio-coordination/availability-overtime'&&request.method==='GET'){
          if(!studioOvertimePreview)return sendJson(response,404,{ok:false,code:'NOT_FOUND'});
          const q=url.searchParams;
          if(q.size!==3||!['date','duration','startsAt'].every(k=>q.getAll(k).length===1)||!/^\d{1,3}$/.test(q.get('duration')||''))
            return sendJson(response,400,{ok:false,code:'STUDIO_INPUT_INVALID'});
          const result=readStudioOvertimePrecheck(store.db,{date:q.get('date'),startsAt:q.get('startsAt'),duration:Number(q.get('duration'))},studioClock());
          return sendJson(response,result.ok?200:result.code==='STUDIO_AVAILABILITY_UNKNOWN'?503:400,result);
        }
        if(url.pathname==='/api/v3/studio-coordination/availability-range'&&request.method==='GET'){
          const q=url.searchParams, args=['band','duration','split',...(q.has('from')?['from']:[])];
          if(q.size!==args.length||!args.every(k=>q.getAll(k).length===1)||!/^\d{1,3}$/.test(q.get('duration')||'')
            ||!['0','1'].includes(q.get('split')))
            return sendJson(response,400,{ok:false,code:'STUDIO_INPUT_INVALID'});
          const result=readStudioAvailabilityRange(store.db,{band:q.get('band'),duration:Number(q.get('duration')),
            allowSplit:q.get('split')==='1',from:q.get('from')??undefined},studioClock(),{capAtBlockEnd:studioCapBufferAtBlockEnd});
          return sendJson(response,result.ok?200:result.code==='STUDIO_AVAILABILITY_UNKNOWN'?503:400,result);
        }
        if(url.pathname==='/api/v3/studio-coordination/impact'&&request.method==='POST'){
          if(url.search)return sendJson(response,400,{ok:false,code:'STUDIO_INPUT_INVALID'});
          const identity=await authenticateScheduling(scheduling,request);
          if(!identity.ok)return sendJson(response,identity.code==='FORBIDDEN'?403:401,{ok:false,code:'STUDIO_LOGIN_REQUIRED'});
          if(browserSessionRuntime?.hasCookie(request)&&!browserSessionRuntime.checkWrite(request).ok)
            return sendJson(response,403,{ok:false,code:'STUDIO_LOGIN_REQUIRED'});
          const input=await readJson(request);
          if(!input||Object.keys(input).length!==2||!validIdentifier(input.scheduleItemId)||
            !Number.isSafeInteger(input.minutes)||input.minutes===0||Math.abs(input.minutes)>1440)
            return sendJson(response,400,{ok:false,code:'STUDIO_INPUT_INVALID'});
          const agent=scheduling.agentService;
          if(!agent)return sendJson(response,503,{ok:false,code:'STUDIO_AVAILABILITY_UNKNOWN'});
          const row=store.db.prepare('SELECT schedule_revision AS expectedScheduleRevision, projection_revision AS expectedProjectionRevision FROM revision_counters WHERE id=1').get();
          const result=agent.previewShift({principal:identity.principal,command:{scheduleItemId:input.scheduleItemId,
            resourceId:'Jenn',minutes:input.minutes,operationId:randomUUID(),...row}});
          if(!result.ok)return sendJson(response,409,{ok:false,code:result.code});
          return sendJson(response,200,{ok:true,estimated:true,before:result.before.plannedStart,
            after:result.after.plannedStart,endsAt:result.after.plannedEnd,bufferMinutes:result.after.bufferAfterMinutes,
            otherSessionsChanged:result.impact.otherSessionsChanged});
        }
        return sendJson(response,404,{ok:false,code:'NOT_FOUND'});
      }

      if(url.pathname==='/api/v3/public/board'||url.pathname.startsWith('/api/v3/public/board/')){
        if(!publicBoardEnabled||!schema12||request.method!=='GET')return sendJson(response,404,{ok:false,code:'NOT_FOUND'});
        if([...url.searchParams].length)return sendJson(response,400,{ok:false,code:'INVALID_REQUEST'});
        const image=/^\/api\/v3\/public\/board\/references\/([A-Za-z0-9._:-]+)$/u.exec(url.pathname);
        if(url.pathname!=='/api/v3/public/board'&&!image)return sendJson(response,404,{ok:false,code:'NOT_FOUND'});
        const view=readPublicSchedulingBoard(store.db);
        if(!image)return sendJson(response,200,view);
        if(!view.orderFacts.some(order=>order.references.some(ref=>ref.id===image[1])))return sendJson(response,404,{ok:false,code:'REFERENCE_NOT_FOUND'});
        return serveReferenceImage(store,image[1],response);
      }

      const referenceRead=request.method==='GET'&&/^\/api\/v3\/business\/references\/([A-Za-z0-9._:-]+)$/u.exec(url.pathname);
      const referenceWrite=request.method==='POST'&&url.pathname==='/api/v3/business/references';
      if(referenceRead||referenceWrite){
        if(!schema12)return sendJson(response,409,{ok:false,code:'CLIENT_PROTOCOL_UPGRADE_REQUIRED',requiredSchema:12});
        const auth=await authenticateScheduling(scheduling,request);
        if(!auth.ok)return sendJson(response,auth.code==='FORBIDDEN'?403:401,{ok:false,code:auth.code});
        if(referenceWrite){
          const operationId=url.searchParams.get('operationId')||'';
          if([...url.searchParams].length!==1||!url.searchParams.has('operationId'))return sendJson(response,400,{ok:false,code:'INVALID_REQUEST'});
          const allowed=scheduling.authorizeReferenceUpload({principal:auth.principal,operationId});
          if(!allowed.ok)return sendJson(response,businessHttpStatus(allowed),allowed);
          let originalName=String(request.headers['x-file-name']||'reference');try{originalName=decodeURIComponent(originalName);}catch{}
          const contentType=String(request.headers['content-type']||'').split(';')[0].trim().toLowerCase();
          const buffer=await readBuffer(request,12*1024*1024);
          if(!revalidateCookieWrite())return;
          const result=store.saveUpload({operationId,originalName,contentType,kind:'image',buffer,role:auth.principal.role,deduplicate:true,requireUnsubmittedOperation:true});
          return sendJson(response,result.status,result);
        }
        if([...url.searchParams].length)return sendJson(response,400,{ok:false,code:'INVALID_REQUEST'});
        const allowed=scheduling.authorizeReferenceRead({principal:auth.principal,uploadId:referenceRead[1]});
        if(!allowed.ok)return sendJson(response,businessHttpStatus(allowed),allowed);
        return serveReferenceImage(store,referenceRead[1],response);
      }

      const business = businessRoute(request.method, url.pathname);
      if (business) {
        if (business.dateQuery ? [...url.searchParams].some(([key])=>key!=='date') || url.searchParams.getAll('date').length>1
          : [...url.searchParams].length) return sendJson(response,400,{ok:false,code:'INVALID_REQUEST'});
        const auth=await authenticateScheduling(scheduling,request);
        if (!auth.ok) return sendJson(response,auth.code==='FORBIDDEN'?403:401,{ok:false,code:auth.code});
        if (typeof scheduling?.[business.method] !== 'function') return sendJson(response,503,{ok:false,code:'SERVICE_UNAVAILABLE'});
        const input={principal:auth.principal};
        if(business.dateQuery&&url.searchParams.has('date'))input.date=url.searchParams.get('date');
        if (business.encoded) {
          try { input[business.key]=decodeURIComponent(business.encoded); } catch { return sendJson(response,400,{ok:false,code:'INVALID_REQUEST'}); }
          if (!validIdentifier(input[business.key])) return sendJson(response,400,{ok:false,code:'INVALID_REQUEST'});
        }
        if (request.method==='POST') {
          input.command=await readJson(request);
          if(!revalidateCookieWrite())return;
          if (!input.command || typeof input.command!=='object' || Array.isArray(input.command)) return sendJson(response,400,{ok:false,code:'INVALID_REQUEST'});
          if (business.key && input.command[business.key]!==input[business.key]) return sendJson(response,400,{ok:false,code:'PATH_COMMAND_MISMATCH'});
          if (business.kind) input.kind=business.kind;
        }
        let result;
        try { result=await scheduling[business.method](input); } catch(error) { result=safeBusinessException(error); }
        const status=result?.code==='INTERNAL_ERROR'?500:businessHttpStatus(result);
        return sendJson(response,status,status===500?{ok:false,code:'INTERNAL_ERROR'}:result);
      }

      const proposalDecisionRoute = request.method === 'POST'
        ? /^\/api\/v[23]\/proposals\/([^/]+)\/decisions$/u.exec(url.pathname)
        : null;
      if (proposalDecisionRoute) {
        if ([...url.searchParams].length !== 0) {
          return sendJson(response, 400, { ok: false, code: 'INVALID_REQUEST' });
        }
        let proposalId;
        try {
          proposalId = decodeURIComponent(proposalDecisionRoute[1]);
        } catch {
          return sendJson(response, 400, { ok: false, code: 'INVALID_REQUEST' });
        }
        if (!validIdentifier(proposalId)) {
          return sendJson(response, 400, { ok: false, code: 'INVALID_REQUEST' });
        }
        const authenticated = await authenticateScheduling(scheduling, request);
        if (!authenticated.ok) {
          const status = authenticated.code === 'FORBIDDEN' ? 403 : 401;
          return sendJson(response, status, { ok: false, code: authenticated.code });
        }
        let command;
        try {
          command = await readJson(request);
        } catch (error) {
          return sendJson(response, 400, {
            ok: false,
            code: error?.message === 'invalid JSON' ? 'INVALID_JSON' : 'INVALID_REQUEST',
          });
        }
        if(!revalidateCookieWrite())return;
        if (!command || typeof command !== 'object' || Array.isArray(command)) {
          return sendJson(response, 400, { ok: false, code: 'INVALID_REQUEST' });
        }
        if (!validIdentifier(command.decisionId)
          || typeof command.decisionType !== 'string'
          || !['accept', 'partiallyAccept', 'reject'].includes(command.decisionType)) {
          return sendMapped(response, mapSchedulingDecisionHttpResult({
            ok: false,
            code: 'SCHEDULING_PROPOSAL_DECISION_COMMAND_INVALID',
          }));
        }
        if (command.proposalId !== proposalId) {
          return sendJson(response, 400, { ok: false, code: 'PROPOSAL_ID_MISMATCH' });
        }
        if (typeof scheduling?.decideProposal !== 'function') {
          return sendJson(response, 503, { ok: false, code: 'SERVICE_UNAVAILABLE' });
        }
        let result;
        try {
          result = await scheduling.decideProposal({
            command,
            principal: authenticated.principal,
          });
        } catch {
          return sendJson(response, 500, { ok: false, code: 'INTERNAL_ERROR' });
        }
        return sendMapped(response, mapSchedulingDecisionHttpResult(result));
      }

      if (request.method === 'POST' && url.pathname === '/api/v1/requests') {
        const submission = await readJson(request);
        const result = store.submitRequest({ submission, role: 'public-submitter' });
        return sendJson(response, result.status, result);
      }

      if (request.method === 'POST' && url.pathname === '/api/v1/uploads') {
        const operationId = url.searchParams.get('operationId') || '';
        const kind = url.searchParams.get('kind') || '';
        let originalName = String(request.headers['x-file-name'] || 'attachment');
        try { originalName = decodeURIComponent(originalName); } catch { originalName = 'attachment'; }
        const contentType = String(request.headers['content-type'] || 'application/octet-stream').split(';')[0].trim().toLowerCase();
        const buffer = await readBuffer(request, 20 * 1024 * 1024);
        const result = store.saveUpload({ operationId, originalName, contentType, kind, buffer, role: 'public-submitter' });
        return sendJson(response, result.status, result);
      }

      if (request.method === 'PUT' && url.pathname === '/api/v1/snapshot') {
        const auth = requireRole(authorize, request, response, 'scheduler');
        if (!auth) return;
        const operationId = request.headers['idempotency-key'];
        const expectedRevision = Number(request.headers['if-match']);
        if (!operationId || !Number.isInteger(expectedRevision)) {
          return sendJson(response, 400, { ok: false, code: 'MISSING_CONCURRENCY_HEADERS' });
        }
        const snapshot = await readJson(request);
        const result = store.replaceSnapshot({ expectedRevision, snapshot, operationId, role: auth.role });
        return sendJson(response, result.status, result);
      }

      return sendJson(response, 404, { ok: false, code: 'NOT_FOUND' });
    } catch (error) {
      const status = Number.isInteger(error.status) ? error.status : 500;
      const code = status === 500 ? 'INTERNAL_ERROR' : error.message === 'invalid JSON' ? 'INVALID_JSON' : 'REQUEST_TOO_LARGE';
      return sendJson(response, status, { ok: false, code });
    }
  };
}
