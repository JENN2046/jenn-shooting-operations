import {openStudioShootingRuntime} from './studio-shooting-startup.mjs';
import {checkStudioDatabase} from './studio-private-files.mjs';
import {sqliteFilenamePath} from './sqlite-file-identity.mjs';
import {closedStudioAuthorityConfig,openClosedStudioAuthority,recoveryBinding,openStudioRecovery} from './studio-authority-startup.mjs';
import {kakaBoardConfig,openKakaBoardFromEnv} from './kaka-board-startup-r1.mjs';
import {createBrowserSessionOptionsFromEnv,requireBrowserSessionRuntime,browserSessionConfigDigest} from './browser-session-v1.mjs';
import {createOwnerFieldV1} from './owner-field-v1.mjs';
import {assertConversationStartupBinding} from './conversation-runtime-v1.mjs';
import {createKioskOnlineOptionsFromEnv,requireKioskOnlineRuntimeV3} from './kiosk-online-runtime-v3.mjs';
import {createKioskOnlineV3} from './kiosk-online-v3.mjs';
import { createKioskServiceBindingV1, requireKioskServiceBindingV1, assertKioskContextIdentityV1 } from './kiosk-service-context-v1.mjs';
import { createDrainingHttpServer, installShutdownSignals } from './server-shutdown.mjs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHttpApp } from './http-app.mjs';
import { authorizeCapability, validateTrustedPrincipal } from './authorization-v2.mjs';
import { loadKioskRuntimeAuthV1 } from './kiosk-runtime-auth-v1.mjs';
import { createReadKioskCurrent } from './kiosk-current-use-case-v2.mjs';
import { createApplyKioskRunEvent } from './kiosk-run-event-use-case-v2.mjs';
import { createSqliteKioskCurrentStore } from './sqlite-kiosk-current-store-v2.mjs';
import { createSqliteKioskRunEventStore } from './sqlite-kiosk-run-event-store-v2.mjs';
import { refreshSqliteSnapshotProjectionsV2 } from './sqlite-run-event-store-v2.mjs';
import { assembleSchedulingInputFromSqliteV1 } from './sqlite-scheduling-input-assembler-v1.mjs';
import { createSqliteSchedulingProposalStoreV1 } from './sqlite-scheduling-proposal-store-v1.mjs';
import { createAgentSchedulingServiceV1 } from './agent-scheduling-service-v1.mjs';
import { createBusinessSchedulingApplication } from './business-scheduling-application-v1.mjs';
import { createBusinessRuntimeOptionsFromEnv } from './business-runtime-auth-v1.mjs';
import { ScheduleStore } from './store.mjs';
import { createWriteAdmissionControl, normalizeWriteAdmissionMode } from './write-admission-v1.mjs';
import { assertG3AuthorityReconciliationStartupAllowed } from './g3-authority-reconciliation-startup-gate-v1.mjs';

export function createKioskV2Application({
  store,
  authenticate,
  authenticationChallenge,
  authorizeDeviceId,
  deviceId,
  businessTimeZone,
  serviceBinding,
  clock = () => new Date(),
  allowedBriefHosts = [],
} = {}) {
  if (!store?.db) throw new TypeError('ScheduleStore is required');
  const writeAdmissionControl = store.writeAdmissionControl;
  if (typeof writeAdmissionControl?.isDisabled !== 'function'
      || typeof writeAdmissionControl?.status !== 'function') {
    throw new TypeError('Kiosk ScheduleStore write admission control is required');
  }
  if (typeof authenticate !== 'function') throw new TypeError('Kiosk authenticate port is required');
  if (authenticationChallenge !== undefined
      && (typeof authenticationChallenge !== 'string' || authenticationChallenge.length === 0)) {
    throw new TypeError('Kiosk authentication challenge must be a non-empty string');
  }
  if (authorizeDeviceId !== undefined && typeof authorizeDeviceId !== 'function') {
    throw new TypeError('Kiosk device authorization port must be a function');
  }
  if ((authorizeDeviceId === undefined) !== (deviceId === undefined)) {
    throw new TypeError('Kiosk device identity and authorization port must be configured together');
  }
  if (deviceId !== undefined
      && (typeof deviceId !== 'string'
        || [...deviceId].length > 160
        || !/^\S(?:[\s\S]*\S)?$/u.test(deviceId))) {
    throw new TypeError('Kiosk device identity must be a valid identifier');
  }
  if (typeof businessTimeZone !== 'string' || businessTimeZone.length === 0) {
    throw new TypeError('Kiosk businessTimeZone is required');
  }
  assertKioskContextIdentityV1(serviceBinding, { deviceId, businessTimeZone });
  const readCurrent = createReadKioskCurrent({
    store: createSqliteKioskCurrentStore({ db: store.db }),
    clock,
  });
  const eventStore = createSqliteKioskRunEventStore({ db: store.db, businessTimeZone, allowedBriefHosts });
  const applyRunEvent = createApplyKioskRunEvent({ serviceBinding, store: eventStore, clock });
  return Object.freeze({
    authenticate,
    authenticationChallenge,
    authorizeDeviceId,
    deviceId,
    writeAdmissionControl,
    readCurrent,
    rejectRunEvent({ principal }) {
      if (writeAdmissionControl.isDisabled()) return;
      return applyRunEvent({ command: null, principal });
    },
    applyRunEvent(input) {
      if (writeAdmissionControl.isDisabled()) {
        return Object.freeze({ ok: false, code: 'WRITE_ADMISSION_DISABLED' });
      }
      return applyRunEvent(input);
    },
  });
}

export function createSchedulingV2Application({
  store,
  authenticate,
  clock = () => new Date(),
  allowedBriefHosts = [],
} = {}) {
  if (!store?.db) throw new TypeError('ScheduleStore is required');
  const writeAdmissionControl = store.writeAdmissionControl;
  if (typeof writeAdmissionControl?.isDisabled !== 'function'
      || typeof writeAdmissionControl?.status !== 'function') {
    throw new TypeError('Scheduling ScheduleStore write admission control is required');
  }
  if (typeof authenticate !== 'function') {
    throw new TypeError('Scheduling authenticate port is required');
  }
  const proposalStore = createSqliteSchedulingProposalStoreV1({
    db: store.db,
    assembleInput: assembleSchedulingInputFromSqliteV1,
    now: clock,
    authorizeAcceptance: (principal, resourceIds) => (
      ['scheduler', 'administrator'].includes(principal?.role)
      && Array.isArray(resourceIds)
      && resourceIds.every(resourceId => principal.resourceIds?.includes(resourceId))
    ),
    refreshProjections: context => {
      const active = store.db.prepare(`SELECT version.config_json
        FROM scheduling_active_config AS active
        JOIN scheduling_config_versions AS version
          ON version.config_version = active.config_version
        WHERE active.id = 1`).get();
      let businessTimeZone = null;
      try {
        businessTimeZone = JSON.parse(active?.config_json ?? 'null')?.businessTimeZone ?? null;
      } catch {}
      if (typeof businessTimeZone !== 'string' || businessTimeZone.length === 0) {
        throw new Error('SCHEDULING_CONFIG_NOT_ACTIVE');
      }
      return refreshSqliteSnapshotProjectionsV2({
        ...context,
        businessTimeZone,
        allowedBriefHosts,
      });
    },
  });
  const business = createBusinessSchedulingApplication({ db: store.db, writeAdmissionControl, clock, proposalStore,
    refreshProjections: context => {
      const row=store.db.prepare(`SELECT v.config_json FROM scheduling_active_config a JOIN scheduling_config_versions v
        ON v.config_version=a.config_version WHERE a.id=1`).get();
      const businessTimeZone=row ? JSON.parse(row.config_json).businessTimeZone : 'Asia/Shanghai';
      return refreshSqliteSnapshotProjectionsV2({ ...context, businessTimeZone, allowedBriefHosts });
    } });
  return Object.freeze({
    ...business,
    // Injection port only. No route or identity is enabled by constructing this facade.
    agentService: createAgentSchedulingServiceV1({ db: store.db, proposalStore,
      application: business, writeAdmissionControl, clock }),
    authenticate,
    writeAdmissionControl,
    decideProposal({ command, principal } = {}) {
      if (writeAdmissionControl.isDisabled()) {
        return Object.freeze({ ok: false, code: 'WRITE_ADMISSION_DISABLED' });
      }
      if (command?.decisionType !== 'reject') {
        try {return proposalStore.accept(command, principal);} catch(error) {if(error.code==='IDEMPOTENCY_KEY_REUSE')return {ok:false,code:error.code};throw error;}
      }
      if (!validateTrustedPrincipal(principal).ok
        || !['scheduler', 'administrator'].includes(principal.role)) {
        return Object.freeze({ ok: false, code: 'TRUSTED_SCHEDULER_REQUIRED' });
      }
      const found = proposalStore.read(command?.proposalId);
      if (!found.ok) return found;
      const authorized = found.proposal.resourceScope.every(resourceId => authorizeCapability({
        principal,
        capability: 'modifySchedule',
        resourceId,
      }).allowed);
      if (!authorized) {
        return Object.freeze({ ok: false, code: 'TRUSTED_SCHEDULER_REQUIRED' });
      }
      return proposalStore.reject(command, principal.subjectId);
    },
  });
}

export function createOperationsServer({
  databasePath,
  uploadRoot,
  tokens,
  clock,
  idFactory,
  orphanMaxAgeMs,
  cleanupIntervalMs = 60 * 60 * 1000,
  orphanCleanupMode = 'inherit',
  orphanCleanupEnableEpoch,
  orphanCleanupDomain,
  kioskAuthenticate,
  kioskAuthenticationChallenge,
  kioskAuthorizeDeviceId,
  kioskDeviceId,
  kioskBusinessTimeZone,
  kioskServiceBinding,
  kioskAllowedBriefHosts = [],
  schedulingAuthenticate,
  schedulingAllowedBriefHosts = [],
  conversationBoundaryFactory,
  kioskOnlineRuntime,
  browserSessionRuntime,
  jsoOrderIntakeAuthorityFile,
  writeAdmissionMode = 'enabled',
  publicBoardEnabled = false,
  closedStudioAuthorityConfig: studioAuthorityConfig,
  studioShootingConfig,
  shutdownTimeoutMs = 25_000,
  shutdownObserver,
}) {
  if(conversationBoundaryFactory!==undefined && kioskAuthenticate!==undefined)
    throw new Error('CONVERSATION_LEGACY_KIOSK_CONFLICT');
  if(kioskOnlineRuntime!==undefined){
    requireKioskOnlineRuntimeV3(kioskOnlineRuntime);
    if(kioskAuthenticate!==undefined||kioskServiceBinding?.mode!=='DISABLED')throw new Error('KIOSK_V3_LEGACY_RUNTIME_CONFLICT');
  }
  const kakaBoardEnabled=Boolean(kakaBoardConfig(process.env));
  if(browserSessionRuntime)requireBrowserSessionRuntime(browserSessionRuntime,process.env);
  const requestedRecovery=recoveryBinding(process.env);
  if(requestedRecovery||studioAuthorityConfig)checkStudioDatabase(sqliteFilenamePath(databasePath));
  const startup = assertG3AuthorityReconciliationStartupAllowed({ databasePath });
  const coreAccepted = startup.reason === 'PROSPECTIVE_CORE_ACCEPTANCE';
  if(studioShootingConfig&&(startup.prepared||!schedulingAuthenticate))throw Error('STUDIO_SHOOTING_WRITABLE_STARTUP_REQUIRED');
  if(coreAccepted&&(Boolean(browserSessionRuntime)!==Boolean(browserSessionConfigDigest(process.env))||(startup.prepared&&browserSessionRuntime)))throw Error('G3_CORE_ACCEPTANCE_BROWSER_SESSION_CONFIG');
  if(coreAccepted&&publicBoardEnabled!==(process.env.JSO_PUBLIC_BOARD==='enabled'))throw new Error('G3_CORE_ACCEPTANCE_PUBLIC_BOARD_CONFIG');
  assertConversationStartupBinding({startup, factory:conversationBoundaryFactory,
    ownerAuthenticate:schedulingAuthenticate, kioskOnlineRuntime});
  if (coreAccepted && (orphanCleanupMode !== 'disabled'
      || kioskAuthenticate !== undefined || kioskServiceBinding?.mode !== 'DISABLED'
      || !schedulingAuthenticate || (startup.prepared && writeAdmissionMode !== 'disabled'))) {
    throw new Error('G3_CORE_ACCEPTANCE_SERVER_CONFIG');
  }
  if(coreAccepted&&(Boolean(kioskOnlineRuntime)!==(process.env.JSO_KIOSK_ONLINE_RUNTIME==='enabled')
    ||(kioskOnlineRuntime&&!kioskOnlineRuntime.matchesConfig(process.env.JSO_KIOSK_ONLINE_IDENTITIES_JSON))))throw new Error('G3_CORE_ACCEPTANCE_KIOSK_CONFIG');
  requireKioskServiceBindingV1(kioskServiceBinding);
  if (kioskAuthenticate === undefined && kioskServiceBinding.mode === 'PROD11_SMOKE_ONLY') {
    throw new Error('KIOSK_SMOKE_CONFIG_REQUIRED');
  }
  const initialWriteAdmissionMode = normalizeWriteAdmissionMode(writeAdmissionMode);
  if (initialWriteAdmissionMode === 'disabled'
      && String(orphanCleanupMode || 'inherit').trim().toLowerCase() !== 'disabled') {
    throw new TypeError('disabled write admission requires disabled orphan cleanup');
  }
  let writeAdmissionControl = createWriteAdmissionControl({
    initialMode: initialWriteAdmissionMode,
  });
  if (startup.prepared) {
    writeAdmissionControl = Object.freeze({ ...writeAdmissionControl,
      enable: () => Object.freeze({ ok: false,
        code: 'G3_CORE_ACCEPTANCE_PREPARED_READ_ONLY_REQUIRED',
        ...writeAdmissionControl.status() }),
    });
  }
  const effectiveClock = clock ?? (() => new Date());
  const store = new ScheduleStore({
    filename: databasePath,
    readOnly: startup.prepared === true,
    writeAdmissionMode,
    uploadRoot,
    clock: effectiveClock,
    idFactory,
    orphanMaxAgeMs,
    orphanCleanupMode,
    orphanCleanupEnableEpoch,
    orphanCleanupDomain,
    writeAdmissionControl,
  });
  if(kioskOnlineRuntime&&!store.db.prepare('SELECT 1 FROM schema_migrations WHERE version=12').get()){store.close();throw new Error('KIOSK_V3_SCHEMA12_REQUIRED');}
  const kioskOnline=kioskOnlineRuntime?createKioskOnlineV3({store,runtime:kioskOnlineRuntime,clock:effectiveClock}):null;
  if (!coreAccepted) store.cleanupOrphanUploads();
  const kiosk = kioskAuthenticate === undefined
    ? null
    : createKioskV2Application({
        store,
        authenticate: kioskAuthenticate,
        authenticationChallenge: kioskAuthenticationChallenge,
        authorizeDeviceId: kioskAuthorizeDeviceId,
        deviceId: kioskDeviceId,
        businessTimeZone: kioskBusinessTimeZone,
        serviceBinding: kioskServiceBinding,
        clock: effectiveClock,
        allowedBriefHosts: kioskAllowedBriefHosts,
      });
  const scheduling = schedulingAuthenticate === undefined
    ? null
    : createSchedulingV2Application({
        store,
        authenticate: request=>browserSessionRuntime?.hasCookie(request)?browserSessionRuntime.authenticate(request):schedulingAuthenticate(request),
        clock: effectiveClock,
        allowedBriefHosts: schedulingAllowedBriefHosts,
      });
  let boundary,kakaBoardRuntime,studioAuthority,studioRecovery,studioShootingRuntime;
  function closeStudio(){
    try{studioShootingRuntime?.close();}
    finally{try{studioRecovery?.close();}finally{studioAuthority?.close();}}
  }
  try {
    if(requestedRecovery||studioAuthorityConfig)checkStudioDatabase(sqliteFilenamePath(databasePath));
    const recovery=recoveryBinding(process.env);
    if(recovery?.digest!==requestedRecovery?.digest)throw Error('STUDIO_RECOVERY_CONFIG_CHANGED');
    if(recovery){
      if(studioAuthorityConfig||startup.prepared||writeAdmissionControl.isDisabled()||!publicBoardEnabled||!scheduling||
        !store.db.prepare('SELECT 1 FROM schema_migrations WHERE version=12').get())
        throw Error('STUDIO_RECOVERY_BINDING_REQUIRED');
      studioRecovery=openStudioRecovery(recovery,store.db,effectiveClock,databasePath);
    }
    if(studioAuthorityConfig)studioAuthority=openClosedStudioAuthority(studioAuthorityConfig,store.db,effectiveClock);
    if(studioShootingConfig) {
      if (!store.db.prepare('SELECT 1 FROM schema_migrations WHERE version=12').get()) throw Error('STUDIO_SHOOTING_SCHEMA12_REQUIRED');
      studioShootingRuntime=openStudioShootingRuntime({...studioShootingConfig,store,databasePath,clock:effectiveClock,writeAdmissionControl});
    }
    boundary = conversationBoundaryFactory?.({store,ownerAuthenticate:schedulingAuthenticate,clock:effectiveClock});
    if(kakaBoardEnabled&&!startup.prepared)kakaBoardRuntime=openKakaBoardFromEnv(process.env,{store,databasePath,clock:effectiveClock,authenticateOperator:request=>{
      if(browserSessionRuntime?.hasCookie(request)){const guard=browserSessionRuntime.checkWrite(request);return guard.ok?guard.principal:null;}
      return schedulingAuthenticate?.(request);
    }});
  } catch (error) { try{closeStudio();}finally{store.close();} throw error; }
  const app = createHttpApp({
    store,
    tokens,
    kiosk,
    kioskOnline,
    scheduling,
    conversationBoundary: boundary,
    kakaBoardRuntime,
    closedStudioAuthority:studioAuthority?.handle,
    studioCoordinationEnabled:Boolean(studioRecovery),
    studioCoordinationRuntime:studioRecovery,
    studioShootingRuntime,
    browserSessionRuntime,
    jsoOrderIntakeAuthorityFile:startup.prepared ? null : jsoOrderIntakeAuthorityFile,
    ownerField:browserSessionRuntime?createOwnerFieldV1({store,runtime:browserSessionRuntime,clock:effectiveClock}):null,
    publicBoardEnabled,
    writeAdmissionControl,
  });
  let cleanupTimer=null;
  const lifecycle=createDrainingHttpServer({handler:app,timeoutMs:shutdownTimeoutMs,
    onEvent:shutdownObserver,
    onDrain:()=>{if(cleanupTimer)clearInterval(cleanupTimer);},
    closeResources:()=>{if(cleanupTimer)clearInterval(cleanupTimer);try{kakaBoardRuntime?.close();}finally{try{closeStudio();}finally{store.close();}}},
  });
  const server=lifecycle.server;
  cleanupTimer = !coreAccepted && cleanupIntervalMs > 0
    ? setInterval(() => {
        try {
          store.cleanupOrphanUploads();
        } catch {
          console.error('Orphan upload cleanup failed; it will retry on the next interval.');
        }
      }, cleanupIntervalMs)
    : null;
  cleanupTimer?.unref();

  const orphanCleanupControl = Object.freeze({
    status: () => store.getOrphanCleanupControlStatus(),
    disable: options => store.disableOrphanCleanup(options),
    enable: options => store.enableOrphanCleanup(options),
  });

  return {
    server,
    store,
    ...(studioShootingRuntime&&{studioShooting:{issueInviteFor:studioShootingRuntime.issueInviteFor,sendNext:studioShootingRuntime.sendNext}}),
    orphanCleanupControl,
    writeAdmissionControl,
    shutdown:lifecycle.shutdown,
    shutdownStatus:lifecycle.status,
    shutdownCompletion:lifecycle.completion,
  };
}

export function createKioskRuntimeOptionsFromEnv(env = process.env) {
  const serviceBinding = createKioskServiceBindingV1({
    context: env.KIOSK_SERVICE_CONTEXT,
    expectedItem: env.KIOSK_SMOKE_EXPECTED_SCHEDULE_ITEM_ID,
    start: env.KIOSK_SMOKE_ACCEPTANCE_RUN_START,
    end: env.KIOSK_SMOKE_ACCEPTANCE_RUN_END,
  });
  const configPath = typeof env.KIOSK_AUTH_CONFIG_PATH === 'string'
    ? env.KIOSK_AUTH_CONFIG_PATH.trim()
    : '';
  if (configPath === '') {
    if (serviceBinding.mode === 'PROD11_SMOKE_ONLY') throw new Error('KIOSK_SMOKE_CONFIG_REQUIRED');
    return Object.freeze({ kioskServiceBinding: serviceBinding });
  }
  if (!isAbsolute(configPath)) throw new Error('KIOSK_AUTH_CONFIG_PATH_NOT_ABSOLUTE');
  const forbiddenCredentialValues = [
    env.VIEWER_TOKEN,
    env.SUBMITTER_TOKEN,
    env.SCHEDULER_TOKEN,
    env.ADMIN_TOKEN,
  ].filter(value => typeof value === 'string' && value.length > 0);
  const runtime = loadKioskRuntimeAuthV1({
    configPath,
    forbiddenCredentialValues,
  });
  if (serviceBinding.context === 'PROD11_PRODUCTION'
    && (runtime.realm !== 'Jenn Shooting Operations Kiosk' || runtime.username !== 'jso-kiosk-prod-01')) {
    throw new Error('KIOSK_PRODUCTION_IDENTITY_MISMATCH');
  }
  assertKioskContextIdentityV1(serviceBinding, runtime.principal ? {
    deviceId: runtime.deviceId, resourceIds: runtime.principal.resourceIds, businessTimeZone: runtime.businessTimeZone,
  } : {});
  return Object.freeze({
    kioskServiceBinding: serviceBinding,
    kioskAuthenticate: runtime.authenticate,
    kioskAuthenticationChallenge: runtime.authenticationChallenge,
    kioskAuthorizeDeviceId: runtime.authorizeDeviceId,
    kioskDeviceId: runtime.deviceId,
    kioskBusinessTimeZone: runtime.businessTimeZone,
    kioskAllowedBriefHosts: runtime.allowedBriefHosts,
  });
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
export function startOperationsFromEnv({conversationBoundaryFactory} = {}) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 3800);
  let databasePath = process.env.DATABASE_PATH || './data/shooting-operations.sqlite';
  assertG3AuthorityReconciliationStartupAllowed({ databasePath });
  databasePath = resolve(databasePath);
  const studioAuthorityConfig=closedStudioAuthorityConfig(process.env);
  const uploadRoot = resolve(process.env.UPLOAD_ROOT || './data/uploads');
  const tokens = {
    viewer: process.env.VIEWER_TOKEN,
    submitter: process.env.SUBMITTER_TOKEN,
    scheduler: process.env.SCHEDULER_TOKEN,
    administrator: process.env.ADMIN_TOKEN,
  };
  const orphanCleanupMode = process.env.ORPHAN_CLEANUP_MODE || 'inherit';
  const orphanCleanupEnableEpoch = process.env.ORPHAN_CLEANUP_ENABLE_EPOCH || undefined;
  const orphanCleanupDomain = process.env.ORPHAN_CLEANUP_DOMAIN || undefined;
  const writeAdmissionMode = process.env.WRITE_ADMISSION_MODE || 'enabled';
  if(![undefined,'disabled','enabled'].includes(process.env.JSO_PUBLIC_BOARD))throw new Error('INVALID_PUBLIC_BOARD_MODE');
  const publicBoardEnabled=process.env.JSO_PUBLIC_BOARD==='enabled';
  const kioskRuntimeOptions = createKioskRuntimeOptionsFromEnv(process.env);
  const { server, writeAdmissionControl, shutdown, shutdownStatus, shutdownCompletion } = createOperationsServer({
    databasePath,
    uploadRoot,
    tokens,
    orphanCleanupMode,
    orphanCleanupEnableEpoch,
    orphanCleanupDomain,
    writeAdmissionMode,
    ...kioskRuntimeOptions,
    publicBoardEnabled,
    closedStudioAuthorityConfig:studioAuthorityConfig,
    jsoOrderIntakeAuthorityFile: process.env.JSO_KAKA_ORDER_INTAKE_AUTHORITY,
    ...createBusinessRuntimeOptionsFromEnv(process.env),
    ...createBrowserSessionOptionsFromEnv(process.env),
    ...createKioskOnlineOptionsFromEnv(process.env),
    conversationBoundaryFactory,
    shutdownObserver:event=>{
      if(event.ok===false&&!process.exitCode)process.exitCode=1;
      console.log(JSON.stringify(event));
    },
  });
  installShutdownSignals({shutdown,completion:shutdownCompletion});

  const enableWriteAdmission = () => {
    if(shutdownStatus().draining){
      console.log(JSON.stringify({event:'WRITE_ADMISSION_ENABLE_REFUSED_DURING_SHUTDOWN'}));return;
    }
    const result = writeAdmissionControl.enable();
    console.log(JSON.stringify({
      event: result.code,
      writeAdmission: result.mode,
      transitionCount: result.transitionCount,
    }));
  };
  if (writeAdmissionControl.isDisabled()) {
    process.on('SIGUSR2', enableWriteAdmission);
    shutdownCompletion.then(() => process.off('SIGUSR2', enableWriteAdmission));
  }

  server.listen(port, host, () => {
    console.log(`Jenn Shooting Operations listening on ${host}:${port}`);
  });
  return server;
}
if (invokedDirectly) startOperationsFromEnv();
