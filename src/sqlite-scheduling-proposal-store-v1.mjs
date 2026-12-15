import { normalizeSchedulingInput } from './scheduling-contract-compat.mjs';
import { assertSchedulingQuiescenceV1, assertGf15CommandPacketV1 } from './sqlite-scheduling-quiescence-v1.mjs';
import {
  canonicalJsonSchedulingV1,
  digestCanonicalJsonSchedulingV1,
} from './scheduling-contract-v1.mjs';
import { normalizeSchedulingConfig } from './scheduling-admin-contract-v2.mjs';
import { generateDeterministicScheduleV1 } from './deterministic-scheduler-v1.mjs';
import { applyCanonicalScheduleAcceptanceInTransactionV2 } from './sqlite-schedule-command-v2.mjs';
import { authorizeCapability, validateTrustedPrincipal } from './authorization-v2.mjs';
import { schedulingOperationIdOwnedByOtherV1 } from './sqlite-scheduling-operation-id-v1.mjs';
import {
  admitSchedulingProposalDecisionV1,
  buildSchedulingProposalDecisionReceiptV1,
  buildSchedulingProposalDecisionCommandV1,
  buildSchedulingProposalEnvelopeV1,
  buildSchedulingProposalGenerationCommandV1,
  buildSchedulingProposalLifecycleV1,
  deriveSchedulingSystemStaleDecisionV1,
  validateSchedulingProposalEnvelopeV1,
} from './scheduling-proposal-contract-v1.mjs';

function denied(code) { return Object.freeze({ ok: false, code }); }
function reservedSystemDecisionId(value) {
  return typeof value === 'string' && value.startsWith('spd_');
}
const ASSEMBLER_DENIALS = new Set([
  'SCHEDULING_PLANNING_RANGE_UNSUPPORTED',
  'SCHEDULING_RESOURCE_NOT_REGISTERED',
  'SCHEDULING_CALENDAR_COMPILE_FAILED',
  'SCHEDULING_REVISION_NOT_READY',
]);

function transaction(db, begin, work) {
  db.exec(begin);
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

function readActiveConfig(db) {
  const row = db.prepare(`SELECT version.config_version, version.config_json,
    version.config_digest, version.algorithm_version, version.calendar_compiler_version,
    version.estimate_policy_version
    FROM scheduling_active_config AS active
    JOIN scheduling_config_versions AS version ON version.config_version = active.config_version
    WHERE active.id = 1`).get();
  if (!row) return null;
  const admitted = normalizeSchedulingConfig(JSON.parse(row.config_json));
  if (!admitted.ok || admitted.configDigest !== row.config_digest
    || admitted.configJson !== row.config_json) return null;
  return { ...row, config: admitted.config };
}

function readRevision(db) {
  return db.prepare('SELECT schedule_revision FROM revision_counters WHERE id = 1').get()?.schedule_revision ?? null;
}

function readProposalRow(db, proposalId) {
  return db.prepare(`SELECT proposal_id, proposal_json, status, terminal_decision_id,
    lifecycle_updated_at FROM scheduling_proposals WHERE proposal_id = ?`).get(proposalId) ?? null;
}

function admitStoredProposal(row) {
  if (!row) return null;
  const admitted = validateSchedulingProposalEnvelopeV1(JSON.parse(row.proposal_json));
  const lifecycle = buildSchedulingProposalLifecycleV1({
    status: row.status, terminalDecisionId: row.terminal_decision_id,
    lifecycleUpdatedAt: row.lifecycle_updated_at,
  });
  if (!admitted.ok || !lifecycle.ok || admitted.proposal.proposalId !== row.proposal_id
    || canonicalJsonSchedulingV1(admitted.proposal) !== row.proposal_json) {
    throw new Error('SCHEDULING_PROPOSAL_STORED_FACT_INVALID');
  }
  return { proposal: admitted.proposal, lifecycle: lifecycle.lifecycle };
}

function insertDecision(db, receipt, proposal, status) {
  db.prepare(`INSERT INTO scheduling_proposal_decisions
    (decision_id, proposal_id, decision_command_digest, decision_type,
     receipt_json, receipt_digest, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    receipt.receipt.decisionId, proposal.proposalId, receipt.receipt.decisionCommandDigest,
    receipt.receipt.decisionType, receipt.receiptJson, receipt.decisionReceiptDigest,
    receipt.receipt.decidedAt,
  );
  const changed = db.prepare(`UPDATE scheduling_proposals SET status = ?,
    terminal_decision_id = ?, lifecycle_updated_at = ?
    WHERE proposal_id = ? AND status = 'draft'`).run(
    status, receipt.receipt.decisionId, receipt.receipt.decidedAt, proposal.proposalId,
  ).changes;
  if (changed !== 1) throw new Error('SCHEDULING_PROPOSAL_DECISION_CAS_FAILED');
}

function admitStoredHumanDecisionReceipt(row, proposal) {
  if (!row) return null;
  try {
    const body = JSON.parse(row.receipt_json);
    const selectedProposalItemIds = body.selectedProposalItemIdsJson === null
      ? null : JSON.parse(body.selectedProposalItemIdsJson);
    const adoptedItems = body.adoptedItemsJson === null
      ? null : JSON.parse(body.adoptedItemsJson);
    const rebuilt = buildSchedulingProposalDecisionReceiptV1({
      decisionId: body.decisionId,
      decisionCommandDigest: body.decisionCommandDigest,
      proposalId: body.proposalId,
      decisionType: body.decisionType,
      selectedProposalItemIds,
      selectionDigest: body.selectionDigest,
      adoptedItems,
      adoptionDigest: body.adoptionDigest,
      decidedBy: body.decidedBy,
      decidedAt: body.decidedAt,
      decisionNote: body.decisionNote,
      baseScheduleRevision: body.baseScheduleRevision,
      currentScheduleRevision: body.currentScheduleRevision,
      resultingScheduleRevision: body.resultingScheduleRevision,
      reasonCode: body.reasonCode,
    }, proposal);
    if (!rebuilt.ok
      || rebuilt.receiptJson !== row.receipt_json
      || rebuilt.decisionReceiptDigest !== row.receipt_digest
      || row.proposal_id !== proposal.proposalId
      || row.decision_command_digest !== rebuilt.receipt.decisionCommandDigest
      || row.decision_type !== rebuilt.receipt.decisionType) {
      throw new Error('stored decision receipt mismatch');
    }
    return rebuilt.receipt;
  } catch {
    throw new Error('SCHEDULING_PROPOSAL_DECISION_STORED_FACT_INVALID');
  }
}

function staleOneInTransaction(db, { proposalId, triggerOperationId, reasonCode, now }) {
  const found = admitStoredProposal(readProposalRow(db, proposalId));
  if (!found) return denied('PROPOSAL_NOT_FOUND');
  const derived = deriveSchedulingSystemStaleDecisionV1({
    proposalId, triggerOperationId, reasonCode,
  });
  if (!derived.ok) return derived;
  const prior = db.prepare(`SELECT proposal_id, decision_command_digest, decision_type,
    receipt_json, receipt_digest FROM scheduling_proposal_decisions
    WHERE decision_id = ?`).get(derived.decisionId);
  if (prior) {
    if (prior.proposal_id !== proposalId
      || prior.decision_command_digest !== derived.decisionCommandDigest
      || prior.decision_type !== 'stale') {
      return denied('IDEMPOTENCY_KEY_REUSE');
    }
    return { ok: true, receipt: {
      ...JSON.parse(prior.receipt_json), decisionReceiptDigest: prior.receipt_digest,
    }, exactReplay: true };
  }
  if (schedulingOperationIdOwnedByOtherV1(db, derived.decisionId, ['proposalDecision'])) {
    return denied('IDEMPOTENCY_KEY_REUSE');
  }
  if (found.lifecycle.status !== 'draft') return denied('PROPOSAL_NOT_DRAFT');
  const built = buildSchedulingProposalDecisionReceiptV1({
    decisionId: derived.decisionId,
    decisionCommandDigest: derived.decisionCommandDigest,
    proposalId, decisionType: 'stale', selectedProposalItemIds: null,
    selectionDigest: null, adoptedItems: null, adoptionDigest: null,
    decidedBy: 'system:scheduling-invalidation-v1', decidedAt: now().toISOString(),
    decisionNote: null, baseScheduleRevision: found.proposal.baseScheduleRevision,
    currentScheduleRevision: readRevision(db), resultingScheduleRevision: null,
    reasonCode,
  }, found.proposal, { triggerOperationId });
  if (!built.ok) return built;
  insertDecision(db, built, found.proposal, 'stale');
  return { ok: true, receipt: built.receipt, exactReplay: false };
}

/** Called only inside a trusted existing write transaction. */
export function staleDraftProposalsInTransactionV1({ db, triggerOperationId, reasonCode,
  now, resourceId = null, schedulingLease = null } = {}) {
  if (!db || typeof now !== 'function') throw new TypeError('transaction and injected clock required');
  assertSchedulingQuiescenceV1({ db, now, lease: schedulingLease });
  const rows = db.prepare(`SELECT proposal_id FROM scheduling_proposals
    WHERE status = 'draft' ORDER BY proposal_id`).all();
  let count = 0;
  for (const row of rows) {
    if (resourceId !== null) {
      const found = admitStoredProposal(readProposalRow(db, row.proposal_id));
      if (!found.proposal.resourceScope.includes(resourceId)) continue;
    }
    const result = staleOneInTransaction(db, {
      proposalId: row.proposal_id, triggerOperationId, reasonCode, now,
    });
    if (!result.ok) throw new Error(`SCHEDULING_STALE_FAILED:${result.code}`);
    count += 1;
  }
  return count;
}

/** Internal-only store. The trusted assembler must read only through the supplied db transaction. */
export function createSqliteSchedulingProposalStoreV1({ db, assembleInput, now,
  refreshProjections, authorizeAcceptance, schedulingLease = null, beforeAcceptanceCommit = null } = {}) {
  if (!db || typeof db.exec !== 'function' || typeof db.prepare !== 'function'
    || typeof assembleInput !== 'function' || typeof now !== 'function'
    || (beforeAcceptanceCommit !== null && typeof beforeAcceptanceCommit !== 'function')) {
    throw new TypeError('SQLite db, trusted input assembler, injected clock, and optional acceptance precondition are required');
  }

  // Only adoptPreview owns this synchronous transaction scope. Ordinary callers
  // retain the original transaction boundaries; no generic nested-transaction bypass.
  let atomicAdoption = false;
  let exactOrder = null;
  const runTransaction = (database, begin, work) => atomicAdoption ? work() : transaction(database, begin, work);
  const expectedMatches = (proposal, expected) => ['inputDigest', 'resultDigest', 'baseScheduleRevision', 'configVersion', 'configDigest']
    .every(key => proposal[key] === expected[key]);

  function readAssembled(command, active, exact = exactOrder) {
    let assembled;
    try {
      assembled = assembleInput({ db, command, activeConfig: active });
    } catch (error) {
      return denied(ASSEMBLER_DENIALS.has(error?.message) ? error.message
        : 'SCHEDULING_INPUT_ASSEMBLY_FAILED');
    }
    if (exact) {
      if (active.config.schemaVersion!==3||active.config.externalNotifications!=='disabled')
        return denied('EXACT_SCHEDULE_LOCAL_ONLY_REQUIRED');
      assembled={...assembled,candidates:assembled.candidates.filter(item=>item.requestId===exact.requestId)};
      if(assembled.candidates.length!==1)return denied('ORDER_NOT_PENDING_SCHEDULE');
    }
    const admitted = normalizeSchedulingInput(assembled);
    if (!admitted.ok) return denied('SCHEDULING_INPUT_INVALID');
    if (admitted.input.configVersion !== active.config_version
      || admitted.input.configDigest !== active.config_digest
      || admitted.input.algorithmVersion !== active.algorithm_version
      || admitted.input.calendarCompilerVersion !== active.calendar_compiler_version
      || admitted.input.estimatePolicyVersion !== active.estimate_policy_version
      || admitted.input.planningWindowStart !== command.planningWindowStart
      || admitted.input.planningWindowEnd !== command.planningWindowEnd
      || canonicalJsonSchedulingV1(admitted.input.resources.map(item => item.resourceId))
        !== canonicalJsonSchedulingV1(command.resourceScope)) return denied('SCHEDULING_INPUT_INVALID');
    return admitted;
  }

  function readStored(proposalId) {
    const found = admitStoredProposal(readProposalRow(db, proposalId));
    return found ? { ok: true, ...found } : denied('PROPOSAL_NOT_FOUND');
  }

  return Object.freeze({
    /** Computes from a consistent read snapshot; never inserts a draft or a receipt. */
    preview(commandInput, trustedActor, { exact = null } = {}) {
      const generation = buildSchedulingProposalGenerationCommandV1(commandInput);
      if (!generation.ok) return generation;
      if (typeof trustedActor !== 'string' || !trustedActor.length
        || (schedulingLease && trustedActor !== schedulingLease.owner)) return denied('TRUSTED_ACTOR_REQUIRED');
      return runTransaction(db, 'BEGIN DEFERRED', () => {
        assertSchedulingQuiescenceV1({ db, now, lease: schedulingLease });
        const active = readActiveConfig(db), revision = readRevision(db);
        if (!active) return denied('SCHEDULING_CONFIG_NOT_ACTIVE');
        if (revision === null) return denied('SCHEDULING_REVISION_NOT_READY');
        const input = readAssembled(generation.command, active, exact);
        if (!input.ok) return input;
        if (input.input.baseScheduleRevision !== revision) return denied('SCHEDULING_INPUT_INVALID');
        const computed = generateDeterministicScheduleV1(input.input, active.config);
        if (!computed.ok) return computed;
        return { ok: true, preview: {
          generationCommand: generation.command,
          proposalId: `sp_${digestCanonicalJsonSchedulingV1({domain:'scheduling-proposal-generation-id-v1',operationId:generation.command.operationId}).slice('sha256:'.length)}`,
          inputDigest: input.inputDigest, resultDigest: computed.resultDigest,
          baseScheduleRevision: revision, configVersion: active.config_version, configDigest: active.config_digest,
          ...(exact&&{projectionRevision:db.prepare('SELECT projection_revision AS value FROM revision_counters WHERE id=1').get()?.value}),
          proposedItems: computed.result.proposedItems, diagnostics: computed.result.diagnostics,
        } };
      });
    },

    /** Exact preview proof + existing generation/acceptance, committed together or not at all. */
    adoptPreview(input, principal, { executionGuard = () => true, exact = null } = {}) {
      if (typeof executionGuard !== 'function') return denied('INVALID_EXECUTION_GUARD');
      const proof = input?.expectedPreview;
      if (!input || Object.keys(input).sort().join(',') !== 'decision,expectedPreview,generationCommand'
        || !proof || Object.keys(proof).sort().join(',') !== 'baseScheduleRevision,configDigest,configVersion,inputDigest,resultDigest'
        || !Number.isSafeInteger(proof.baseScheduleRevision) || proof.baseScheduleRevision < 0
        || !['inputDigest','resultDigest','configDigest'].every(key => /^sha256:[a-f0-9]{64}$/.test(proof[key]))
        || typeof proof.configVersion !== 'string') return denied('INVALID_PREVIEW_ADOPTION');
      if (!validateTrustedPrincipal(principal).ok || !Array.isArray(input.generationCommand?.resourceScope)
        || !input.generationCommand.resourceScope.length
        || input.generationCommand.resourceScope.some(resourceId => !authorizeCapability({principal,capability:'modifySchedule',resourceId}).allowed)) return denied('TRUSTED_SCHEDULER_REQUIRED');
      if (atomicAdoption) return denied('NESTED_ADOPTION_FORBIDDEN');
      const rollbackDenial = result => { const error = new Error('ATOMIC_ADOPTION_DENIED'); error.adoptionDenial = result; throw error; };
      try {
        return transaction(db, 'BEGIN IMMEDIATE', () => {
          atomicAdoption = true;
          exactOrder = exact;
          try {
            if(exact&&db.prepare('SELECT projection_revision AS value FROM revision_counters WHERE id=1').get()?.value!==exact.projectionRevision)
              rollbackDenial(denied('SCHEDULING_PREVIEW_CHANGED'));
            const generated = this.generate(input.generationCommand, principal.subjectId, proof);
            if (!generated.ok) rollbackDenial(generated);
            if (input.decision?.proposalId !== generated.proposal.proposalId) rollbackDenial(denied('PREVIEW_PROPOSAL_MISMATCH'));
            if(exact){
              const items=JSON.parse(generated.proposal.proposedItemsJson);
              const item=items[0];
              if(items.length!==1||input.decision.decisionType!=='accept'||input.decision.selectedProposalItemIds?.length!==1||
                input.decision.selectedProposalItemIds[0]!==item.proposalItemId||
                ['requestId','resourceId','plannedStart','plannedEnd','bufferAfterMinutes'].some(key=>item[key]!==exact[key]))
                rollbackDenial(denied('EXACT_SCHEDULE_PREVIEW_CHANGED'));
            }
            const accepted = this.accept(input.decision, principal);
            if (!accepted.ok || !['accept','partiallyAccept'].includes(accepted.receipt?.decisionType)) rollbackDenial(accepted.ok ? denied('SCHEDULING_PREVIEW_STALE') : accepted);
            if (executionGuard() !== true) rollbackDenial(denied('AGENT_EXECUTION_WINDOW_CLOSED'));
            return accepted;
          } finally { atomicAdoption = false; exactOrder = null; }
        });
      } catch (error) { if (error.adoptionDenial) return error.adoptionDenial; throw error; }
    },

    generate(commandInput, trustedActor, expectedPreview = null) {
      const generation = buildSchedulingProposalGenerationCommandV1(commandInput);
      if (!generation.ok) return generation;
      if (typeof trustedActor !== 'string' || trustedActor.length === 0
        || (schedulingLease && trustedActor !== schedulingLease.owner)) return denied('TRUSTED_ACTOR_REQUIRED');
      const command = generation.command;
      runTransaction(db, 'BEGIN DEFERRED', () => {
        assertSchedulingQuiescenceV1({ db, now, lease: schedulingLease });
        assertGf15CommandPacketV1(db, command, schedulingLease);
      });
      const existing = db.prepare(`SELECT proposal_id, generation_command_digest
        FROM scheduling_proposals WHERE generation_operation_id = ?`).get(command.operationId);
      if (existing) {
        if (existing.generation_command_digest !== generation.commandDigest) return denied('IDEMPOTENCY_KEY_REUSE');
        const stored = readStored(existing.proposal_id);
        return expectedPreview && (!stored.ok || !expectedMatches(stored.proposal, expectedPreview))
          ? denied('SCHEDULING_PREVIEW_CHANGED') : stored;
      }

      const snapshot = runTransaction(db, 'BEGIN DEFERRED', () => {
        assertSchedulingQuiescenceV1({ db, now, lease: schedulingLease });
        const active = readActiveConfig(db);
        const revision = readRevision(db);
        if (!active) return denied('SCHEDULING_CONFIG_NOT_ACTIVE');
        if (revision === null) return denied('SCHEDULING_REVISION_NOT_READY');
        const input = readAssembled(command, active);
        if (!input.ok) return input;
        if (input.input.baseScheduleRevision !== revision) return denied('SCHEDULING_INPUT_INVALID');
        return { ok: true, active, input, revision };
      });
      if (!snapshot.ok) return snapshot;
      const computed = generateDeterministicScheduleV1(snapshot.input.input, snapshot.active.config);
      if (!computed.ok) return computed;
      if (expectedPreview && !expectedMatches({inputDigest:snapshot.input.inputDigest,resultDigest:computed.resultDigest,
        baseScheduleRevision:snapshot.revision,configVersion:snapshot.active.config_version,configDigest:snapshot.active.config_digest}, expectedPreview)) return denied('SCHEDULING_PREVIEW_CHANGED');
      const createdAt = now().toISOString();
      const proposalId = `sp_${digestCanonicalJsonSchedulingV1({
        domain: 'scheduling-proposal-generation-id-v1', operationId: command.operationId,
      }).slice('sha256:'.length)}`;
      const built = buildSchedulingProposalEnvelopeV1({
        proposalId, schemaVersion: 1, baseScheduleRevision: snapshot.revision,
        algorithmVersion: snapshot.input.input.algorithmVersion,
        calendarCompilerVersion: snapshot.input.input.calendarCompilerVersion,
        timeZoneDataVersion: snapshot.input.input.timeZoneDataVersion,
        estimatePolicyVersion: snapshot.input.input.estimatePolicyVersion,
        configVersion: snapshot.input.input.configVersion,
        configDigest: snapshot.input.input.configDigest,
        planningWindowStart: command.planningWindowStart,
        planningWindowEnd: command.planningWindowEnd,
        resourceScope: command.resourceScope,
        inputSnapshotJson: snapshot.input.inputJson,
        inputDigest: snapshot.input.inputDigest,
        proposedItemsJson: canonicalJsonSchedulingV1(computed.result.proposedItems),
        diagnosticsJson: canonicalJsonSchedulingV1(computed.result.diagnostics),
        resultDigest: computed.resultDigest,
        generationOperationId: command.operationId,
        generationCommandDigest: generation.commandDigest,
        createdBy: trustedActor, createdAt,
      });
      if (!built.ok) return built;
      return runTransaction(db, 'BEGIN IMMEDIATE', () => {
        assertSchedulingQuiescenceV1({ db, now, lease: schedulingLease });
        const replay = db.prepare(`SELECT proposal_id, generation_command_digest
          FROM scheduling_proposals WHERE generation_operation_id = ?`).get(command.operationId);
        if (replay) return replay.generation_command_digest === generation.commandDigest
          ? readStored(replay.proposal_id) : denied('IDEMPOTENCY_KEY_REUSE');
        if (schedulingOperationIdOwnedByOtherV1(db, command.operationId, ['proposalGeneration'])) {
          return denied('IDEMPOTENCY_KEY_REUSE');
        }
        const currentActive = readActiveConfig(db);
        const currentRevision = readRevision(db);
        if (!currentActive || currentRevision !== snapshot.revision
          || currentActive.config_version !== snapshot.active.config_version
          || currentActive.config_digest !== snapshot.active.config_digest) {
          return denied('SCHEDULING_INPUT_CHANGED_RETRY');
        }
        const currentInput = readAssembled(command, currentActive);
        if (!currentInput.ok || currentInput.inputDigest !== snapshot.input.inputDigest) {
          return denied('SCHEDULING_INPUT_CHANGED_RETRY');
        }
        db.prepare(`INSERT INTO scheduling_proposals
          (proposal_id, proposal_json, generation_operation_id, generation_command_digest,
           input_digest, result_digest, base_schedule_revision, config_version, status,
           terminal_decision_id, created_at, lifecycle_updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', NULL, ?, ?)`).run(
          proposalId, canonicalJsonSchedulingV1(built.proposal), command.operationId,
          generation.commandDigest, snapshot.input.inputDigest, computed.resultDigest,
          snapshot.revision, snapshot.active.config_version, createdAt, createdAt,
        );
        return { ok: true, proposal: built.proposal, lifecycle: {
          status: 'draft', terminalDecisionId: null, lifecycleUpdatedAt: createdAt,
        } };
      });
    },

    read(proposalId) {
      return readStored(proposalId);
    },

    reject(decisionInput, trustedActor) {
      if (typeof trustedActor !== 'string' || trustedActor.length === 0
        || (schedulingLease && trustedActor !== schedulingLease.owner)) return denied('TRUSTED_ACTOR_REQUIRED');
      return runTransaction(db, 'BEGIN IMMEDIATE', () => {
        assertSchedulingQuiescenceV1({ db, now, lease: schedulingLease });
        const prior = db.prepare(`SELECT proposal_id, decision_command_digest, decision_type,
          receipt_json, receipt_digest FROM scheduling_proposal_decisions
          WHERE decision_id = ?`).get(decisionInput?.decisionId);
        if (prior && prior.proposal_id !== decisionInput?.proposalId) {
          return denied('IDEMPOTENCY_KEY_REUSE');
        }
        const found = admitStoredProposal(readProposalRow(db, decisionInput?.proposalId));
        if (!found) return denied('PROPOSAL_NOT_FOUND');
        const admitted = admitSchedulingProposalDecisionV1(decisionInput, found.proposal);
        if (!admitted.ok) return admitted;
        assertGf15CommandPacketV1(db, admitted.command, schedulingLease);
        if (admitted.command.decisionType !== 'reject') return denied('PROPOSAL_ACCEPT_NOT_WIRED');

        if (prior) {
          if (prior.decision_type !== 'reject'
            || prior.decision_command_digest !== admitted.decisionCommandDigest) {
            return denied('IDEMPOTENCY_KEY_REUSE');
          }
          const receipt = admitStoredHumanDecisionReceipt(prior, found.proposal);
          const operation = db.prepare(`SELECT kind, response_json, request_digest FROM operations
            WHERE operation_id = ?`).get(admitted.command.decisionId);
          if (!operation) {
            db.prepare(`INSERT INTO operations
              (operation_id, kind, response_json, created_at, request_digest)
              VALUES (?, 'rejectSchedulingProposal', ?, ?, ?)`).run(
              admitted.command.decisionId, canonicalJsonSchedulingV1(receipt),
              receipt.decidedAt, admitted.decisionCommandDigest,
            );
          }
          return { ok: true, receipt, exactReplay: true };
        }

        if (schedulingOperationIdOwnedByOtherV1(db, admitted.command.decisionId,
          ['operation', 'proposalDecision'])) return denied('IDEMPOTENCY_KEY_REUSE');

        const operation = db.prepare(`SELECT kind, response_json, request_digest FROM operations
          WHERE operation_id = ?`).get(admitted.command.decisionId);
        if (operation && operation.kind !== 'rejectSchedulingProposal') {
          return denied('IDEMPOTENCY_KEY_REUSE');
        }
        if (operation && JSON.parse(operation.response_json).proposalId !== admitted.command.proposalId) {
          return denied('IDEMPOTENCY_KEY_REUSE');
        }
        if (operation) return operation.request_digest === admitted.decisionCommandDigest
          ? { ok: true, receipt: JSON.parse(operation.response_json), exactReplay: true }
          : denied('IDEMPOTENCY_KEY_REUSE');

        if (reservedSystemDecisionId(admitted.command.decisionId)) {
          return denied('DECISION_ID_RESERVED');
        }
        if (found.lifecycle.status !== 'draft') return denied('PROPOSAL_NOT_DRAFT');
        const decidedAt = now().toISOString();
        const built = buildSchedulingProposalDecisionReceiptV1({
          decisionId: admitted.command.decisionId,
          decisionCommandDigest: admitted.decisionCommandDigest,
          proposalId: found.proposal.proposalId, decisionType: 'reject',
          selectedProposalItemIds: null, selectionDigest: null,
          adoptedItems: null, adoptionDigest: null,
          decidedBy: trustedActor, decidedAt,
          decisionNote: admitted.command.decisionNote,
          baseScheduleRevision: found.proposal.baseScheduleRevision,
          currentScheduleRevision: null, resultingScheduleRevision: null,
          reasonCode: 'HUMAN_REJECTED',
        }, found.proposal);
        if (!built.ok) return built;
        db.prepare(`INSERT INTO operations
          (operation_id, kind, response_json, created_at, request_digest)
          VALUES (?, 'rejectSchedulingProposal', ?, ?, ?)`).run(
          admitted.command.decisionId, canonicalJsonSchedulingV1(built.receipt), decidedAt,
          admitted.decisionCommandDigest,
        );
        insertDecision(db, built, found.proposal, 'rejected');
        return { ok: true, receipt: built.receipt, exactReplay: false };
      });
    },

    /** Local application use case; no HTTP route or autonomous Agent caller is wired. */
    accept(decisionInput, principal) {
      if (typeof authorizeAcceptance !== 'function'
        || typeof refreshProjections !== 'function') return denied('PROPOSAL_ACCEPT_NOT_WIRED');
      if (!validateTrustedPrincipal(principal).ok || (schedulingLease && principal.subjectId !== schedulingLease.owner)) return denied('TRUSTED_SCHEDULER_REQUIRED');
      return runTransaction(db, 'BEGIN IMMEDIATE', () => {
        assertSchedulingQuiescenceV1({ db, now, lease: schedulingLease });
        const operation = db.prepare(`SELECT kind, response_json, request_digest FROM operations
          WHERE operation_id = ?`).get(decisionInput?.decisionId);
        if (operation && !['acceptSchedulingProposal', 'acceptSchedulingProposalStale']
          .includes(operation.kind)) return denied('IDEMPOTENCY_KEY_REUSE');
        if (operation && JSON.parse(operation.response_json).proposalId !== decisionInput?.proposalId) {
          return denied('IDEMPOTENCY_KEY_REUSE');
        }
        const reused = db.prepare(`SELECT proposal_id FROM scheduling_proposal_decisions
          WHERE decision_id = ?`).get(decisionInput?.decisionId);
        if (reused && reused.proposal_id !== decisionInput?.proposalId) {
          return denied('IDEMPOTENCY_KEY_REUSE');
        }
        const found = admitStoredProposal(readProposalRow(db, decisionInput?.proposalId));
        if (!found) return denied('PROPOSAL_NOT_FOUND');
        const admitted = buildSchedulingProposalDecisionCommandV1(decisionInput, found.proposal);
        if (!admitted.ok) return admitted;
        if (schedulingOperationIdOwnedByOtherV1(db, admitted.command.decisionId,
          ['operation', 'proposalDecision'])) return denied('IDEMPOTENCY_KEY_REUSE');
        assertGf15CommandPacketV1(db, admitted.command, schedulingLease);
        if (!['accept', 'partiallyAccept'].includes(admitted.command.decisionType)) {
          return denied('PROPOSAL_ACCEPT_DECISION_TYPE_INVALID');
        }
        const allItems = JSON.parse(found.proposal.proposedItemsJson);
        const bySelectedId = new Map(allItems.map(item => [item.proposalItemId, item]));
        const selectedResourceIds = [...new Set(admitted.command.selectedProposalItemIds
          .map(id => bySelectedId.get(id).resourceId))];
        if (authorizeAcceptance(principal, selectedResourceIds) !== true
          || selectedResourceIds.some(resourceId => !authorizeCapability({
            principal, capability: 'modifySchedule', resourceId,
          }).allowed)) return denied('TRUSTED_SCHEDULER_REQUIRED');
        if (operation) return operation.request_digest === admitted.decisionCommandDigest
          ? { ok: true, receipt: JSON.parse(operation.response_json), exactReplay: true }
          : denied('IDEMPOTENCY_KEY_REUSE');
        const prior = db.prepare(`SELECT decision_command_digest, receipt_json, receipt_digest
          FROM scheduling_proposal_decisions WHERE decision_id = ?`).get(admitted.command.decisionId);
        if (prior) return prior.decision_command_digest === admitted.decisionCommandDigest
          ? { ok: true, receipt: {
            ...JSON.parse(prior.receipt_json), decisionReceiptDigest: prior.receipt_digest,
          }, exactReplay: true } : denied('IDEMPOTENCY_KEY_REUSE');
        if (reservedSystemDecisionId(admitted.command.decisionId)) {
          return denied('DECISION_ID_RESERVED');
        }
        if (found.lifecycle.status !== 'draft') return denied('PROPOSAL_NOT_DRAFT');
        const proposal = found.proposal;
        const current = db.prepare(`SELECT schedule_revision, projection_revision
          FROM revision_counters WHERE id = 1`).get();
        if (!current) throw new Error('SCHEDULING_COUNTERS_MISSING');
        const active = readActiveConfig(db);
        let staleReason = null;
        if (current.schedule_revision !== proposal.baseScheduleRevision) {
          staleReason = 'SCHEDULE_REVISION_CHANGED';
        } else if (!active || active.config_version !== proposal.configVersion
          || active.config_digest !== proposal.configDigest) {
          staleReason = 'SCHEDULING_CONFIG_CHANGED';
        } else if (!active.config.compatibleAlgorithmVersions.includes(proposal.algorithmVersion)
          || active.algorithm_version !== proposal.algorithmVersion) {
          staleReason = 'SCHEDULING_ALGORITHM_UNSUPPORTED';
        }
        let input = null;
        if (!staleReason) {
          input = readAssembled({ planningWindowStart: proposal.planningWindowStart,
            planningWindowEnd: proposal.planningWindowEnd, resourceScope: proposal.resourceScope }, active);
          if (!input.ok) return input;
          if (input.inputDigest !== proposal.inputDigest) {
            staleReason = 'SCHEDULING_INPUT_CHANGED';
          }
        }
        if (staleReason) {
          const stale = staleOneInTransaction(db, {
            proposalId: proposal.proposalId,
            triggerOperationId: admitted.command.decisionId, reasonCode: staleReason, now,
          });
          if (!stale.ok) return stale;
          db.prepare(`INSERT INTO operations
            (operation_id, kind, response_json, created_at, request_digest)
            VALUES (?, 'acceptSchedulingProposalStale', ?, ?, ?)`).run(
            admitted.command.decisionId, canonicalJsonSchedulingV1(stale.receipt),
            stale.receipt.decidedAt, admitted.decisionCommandDigest,
          );
          return stale;
        }
        const recomputed = generateDeterministicScheduleV1(input.input, active.config);
        if (!recomputed.ok || recomputed.resultDigest !== proposal.resultDigest) {
          throw new Error('SCHEDULING_HARD_CONSTRAINT_REVALIDATION_FAILED');
        }
        const byId = new Map(recomputed.result.proposedItems.map(item => [item.proposalItemId, item]));
        const selected = admitted.command.selectedProposalItemIds.map(id => byId.get(id));
        if (selected.some(item => !item)) throw new Error('SCHEDULING_SELECTION_REVALIDATION_FAILED');
        const decidedAt = now().toISOString();
        // A valid preview can expire while the owner is reviewing it. Recheck
        // the clock inside the acceptance transaction before any schedule write.
        if (selected.some(item => Date.parse(item.plannedStart) <= Date.parse(decidedAt))) {
          return denied('SCHEDULE_PAST_INTERVAL');
        }
        if (beforeAcceptanceCommit) beforeAcceptanceCommit({
          db, proposal, selectedItems: selected, decision: admitted.command, decidedAt,
        });
        const applied = applyCanonicalScheduleAcceptanceInTransactionV2({ db, proposal,
          selectedItems: selected, decisionId: admitted.command.decisionId,
          currentScheduleRevision: current.schedule_revision,
          currentProjectionRevision: current.projection_revision, at: decidedAt,
          refreshProjections, schedulingLease });
        const built = buildSchedulingProposalDecisionReceiptV1({
          decisionId: admitted.command.decisionId,
          decisionCommandDigest: admitted.decisionCommandDigest,
          proposalId: proposal.proposalId,
          decisionType: admitted.command.decisionType,
          selectedProposalItemIds: admitted.command.selectedProposalItemIds,
          selectionDigest: admitted.selectionDigest,
          adoptedItems: applied.adoptedItems,
          adoptionDigest: digestCanonicalJsonSchedulingV1({
            domain: 'scheduling-proposal-adoption-v1', adoptedItems: applied.adoptedItems,
          }),
          decidedBy: principal.subjectId, decidedAt,
          decisionNote: admitted.command.decisionNote,
          baseScheduleRevision: proposal.baseScheduleRevision,
          currentScheduleRevision: current.schedule_revision,
          resultingScheduleRevision: applied.scheduleRevision,
          reasonCode: null,
        }, proposal);
        if (!built.ok) throw new Error(`SCHEDULING_ACCEPT_RECEIPT_INVALID:${built.code}`);
        db.prepare(`INSERT INTO operations
          (operation_id, kind, response_json, created_at, request_digest)
          VALUES (?, 'acceptSchedulingProposal', ?, ?, ?)`).run(
          admitted.command.decisionId, canonicalJsonSchedulingV1(built.receipt), decidedAt,
          admitted.decisionCommandDigest,
        );
        db.prepare(`INSERT INTO audit_log (action, role, entity_id, revision, result, created_at)
          VALUES ('acceptSchedulingProposal', ?, ?, ?, 'accepted', ?)`).run(
          principal.role, proposal.proposalId, applied.scheduleRevision, decidedAt,
        );
        insertDecision(db, built, proposal,
          admitted.command.decisionType === 'accept' ? 'accepted' : 'partiallyAccepted');
        staleDraftProposalsInTransactionV1({ db,
          triggerOperationId: admitted.command.decisionId,
          reasonCode: 'SCHEDULE_REVISION_CHANGED', now, schedulingLease });
        return { ok: true, receipt: built.receipt, exactReplay: false };
      });
    },

    stale({ proposalId, triggerOperationId, reasonCode } = {}) {
      return runTransaction(db, 'BEGIN IMMEDIATE', () => {
        assertSchedulingQuiescenceV1({ db, now, lease: schedulingLease });
        if (schedulingLease) return denied('GF15_COMMAND_NOT_BOUND');
        return staleOneInTransaction(db, { proposalId, triggerOperationId, reasonCode, now });
      });
    },
  });
}
