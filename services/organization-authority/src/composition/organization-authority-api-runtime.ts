import { canonicalSha256 } from '@echo-brain/federation-protocol';
import { validateOrganizationAuthorityOrigin, validateProjectIdV1 } from '@echo-brain/organization-api';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import { createPersonDocumentApplicationV1 } from '../application/document-v1.js';
import { SqlitePersonDocumentRepositoryV1 } from '../adapters/persistence/sqlite/document-v1.js';
import { SqlitePersonTextSourceInboxV1 } from '../adapters/persistence/sqlite/person-text-source-v1.js';
import { createPersonDocumentReviewsV1 } from './person-document-reviews-v1.js';
import { createPersonDocumentUploadStagingV1 } from '../adapters/files/document-upload-staging-v1.js';
import { startPersonDocumentProcessingV1 } from './person-document-processing-v1.js';
import { createPersonResearchEvalV1 } from './person-research-eval-v1.js';
import { createPersonTriggerRunsV1 } from './person-trigger-runs-v1.js';
import { createPersonOpenItemsV1 } from './person-open-items-v1.js';
import { createAskFollowUpSinksV1 } from './ask-follow-up-sink-v1.js';
import { createPersonChangesV1 } from './person-changes-v1.js';
import { createPersonProjectActivityV1 } from './person-project-activity-v1.js';
import { SqlitePersonProjectActivityV1 } from '../adapters/persistence/sqlite/person-project-activity-v1.js';
import { createPersonAskCheckV1 } from './person-ask-check-v1.js';
import type { PersonReviewStatusesV1 } from './person-meeting-runtime-v1.js';
import { SqliteTriggerRunsV1 } from '../adapters/persistence/sqlite/trigger-runs-v1.js';
import { SqliteImpactItemsV1 } from '../adapters/persistence/sqlite/impact-items-v1.js';
import { SqliteOpenItemPeopleV1 } from '../adapters/persistence/sqlite/open-item-people-v1.js';
import type { PersonTriggerRunsHttpApplicationV1 } from '../presentation/person-trigger-runs-http-application.js';
import { createAgenticResearchV1, type AskFollowUpDraftV1, type AskFollowUpSinkV1 } from '@echo-brain/organization-authority-kernel/answer-composition/agentic-ask-v1';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import { STAGING_AUTHORITY_ORIGIN_V1 } from "@echo-brain/organization-authority-kernel/composition/staging-authority-environment-v1";
import { createProjectContextApplicationV1 } from '../application/project-context-application-v1.js';
import { SqliteProjectContextRepositoryV1 } from '../adapters/persistence/sqlite/project-context-v1.js';
import { createRecordProjectAuthorizationV1 } from './person-record-project-scope-v1.js';
import { everyProjectPageV1 } from './person-local-source-helpers-v1.js';
import { createPersonToolsHttpApplicationV4 } from '../presentation/person-tools-http-application.js';
import type { CoreRuntimeObservationScopeV1 } from "@echo-brain/organization-authority-kernel/shared/core-runtime-observation-v1";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  PersonRecordReaderV1,
  openOrganizationRecordDatabase,
  type RecordApproverProjectorV1,
} from "@echo-brain/organization-record/organization-record-api-v1";
import type { AddressInfo } from "node:net";
import { SqlitePersonSessionRepository } from "../adapters/persistence/sqlite/sqlite-person-session-repository.js";
import { SqlitePersonRecordReadAuditV1 } from "../adapters/persistence/sqlite/person-record-read-audit-v1.js";
import { openAuthorityDatabase } from "@echo-brain/organization-authority-kernel/adapters/persistence/sqlite/open-authority-database";
import { NodePersonSessionCrypto } from "../adapters/security/node-person-session-crypto.js";
import { OpenIdClientPersonSessionProvider } from "../adapters/oidc/openid-client-person-session-provider.js";
import { PersonIdentitySessionApplication } from "../application/person-identity-sessions.js";
import type { PersonSessionOidcConfiguration } from "@echo-brain/organization-authority-kernel/application/ports/person-session-dependencies";
import { SystemAuthorityClock } from "../adapters/system/system-authority-clock.js";
import { createOrganizationAuthorityHttpServer } from "../presentation/organization-authority-http-server.js";
import { LazyPersonSessionOidcProvider, type PersonSessionOidcAuthorizationProvider } from "./lazy-person-session-oidc-provider.js";
import { createPersonRecordReadRouteV1 } from "./person-record-read-route.js";
import { createPersonRecordSearchRouteV1, personMeetingReleaseOptionsV1 } from "./person-record-search-route.js";
import { PersonEmployeeLifecycleApplication } from "../application/person-employee-lifecycle.js";
import { createPersonEmployeeHttpApplication } from "../presentation/person-employee-http-application.js";
import { readableSearchGenerationContractV1 } from "./readable-search-generation-composition.js";
import { AUTHORITY_RECORD_INPUT_CODECS_V1 } from "./authority-record-protocols-v1.js";
import { verifyAuthorityStateLineage } from "@echo-brain/organization-authority-kernel/composition/verify-authority-state-lineage";
import { createPersonSourceEvidenceRouteV1 } from "./person-source-evidence-route.js";
import { bindPersonLiveEvidenceDeskV1, createPersonLiveAnswerRouteV1 } from './person-live-answer-route-v1.js';
import { personWorkspaceGrantsV1 } from './person-workspace-evidence-v1.js';
import type {
  OpenedPersonLiveConnectorV1, PersonContextProjectNamesV1, PersonLiveConnectorDefinitionV1, PersonLiveConnectorSourceV1,
} from '../application/ports/person-context-live-runtime-v1.js';
import { personLiveConnectorDefinitionsV1 } from './person-live-connector-registry-v1.js';
import { SqlitePersonAgenticAskAuditV1 } from "../adapters/persistence/sqlite/person-agentic-ask-audit-v1.js";
import { SqlitePersonOriginalContextRetrievalV1 } from "../adapters/persistence/sqlite/person-original-context-retrieval-v1.js";
import { SqlitePersonOriginalItemsV1 } from "../adapters/persistence/sqlite/person-original-items-v1.js";
import { SqlitePersonListDirectoryV1 } from "../adapters/persistence/sqlite/person-list-directory-v1.js";
import { createPersonListRouteV1 } from "./person-list-v1-route.js";
import type { AnswerCompositionGenerationBindingV1 } from "@echo-brain/organization-authority-kernel/composition/answer-composition-generation-bundle-v1";
import type { ProviderHttpApplicationV1 } from "@echo-brain/organization-authority-kernel/application/ports/provider-http-application-v1";
import type {
  PersonExternalIdentityRuntimeBundleV1,
  OpenedPersonExternalIdentityRuntimeV1,
} from "@echo-brain/organization-authority-kernel/composition/person-external-identity-runtime";

export interface OrganizationAuthorityApiRuntimeConfig {
  readonly state_directory: string;
  readonly host: "127.0.0.1" | "::1";
  readonly port: number;
  /** Public Authority origin used to bind the registered OIDC callback. */
  readonly authority_url: string;
  readonly oidc: PersonSessionOidcConfiguration;
  readonly client_authentication:
    | { readonly method: "none" }
    | {
        readonly method: "client_secret_basic" | "client_secret_post";
        readonly client_secret: string;
      };
  readonly pkce_sealing_key: Uint8Array;
}

export interface PersonHttpRuntimeResourcesV1 {
  readonly meeting_generation?: AnswerCompositionGenerationBindingV1;
  readonly on_processing_queued?: () => void;
  readonly database: import('better-sqlite3').Database;
  readonly record: import('better-sqlite3').Database;
  readonly coordinates: { readonly authority_id: string; readonly organization_id: string; readonly state_lineage_id: string };
}
interface PersonHttpRuntimeV1 {
  meetingOrigin?(itemId: string): string | undefined;
  /** Files the cards an Ask drafted about the asker's own captured meetings on those meetings (ADR-0059). */
  fileMeetingTasks?(actor: PersonAccessAuthorization, drafts: readonly AskFollowUpDraftV1[]): void;
  /** The title of a meeting the actor recorded, for an Ask asked on its page (ADR-0059). */
  meetingTitle?(actor: PersonAccessAuthorization, contextId: string): string | undefined;
  /** Sources sharing the personal intake connection; discovery remains independent of processing. */
  readonly live_connectors?: readonly PersonLiveConnectorDefinitionV1[];
  readonly applications: readonly ProviderHttpApplicationV1[];
  readonly processing?: import('./organization-authority-service-lifecycle.js').OrganizationAuthorityProcessingCycleV1;
  tools?(token: string): Promise<readonly import('@echo-brain/organization-api').OrganizationPersonToolV4[]>;
  /** The meetings waiting for each person's review, for the change check (ADR-0036); absent with no personal meeting runtime. */
  reviewStatuses?(): Promise<PersonReviewStatusesV1>;
  close(): void;
}
export interface OrganizationAuthorityApiRuntimeDependencies {
  readonly document_reviews_v1?: true;
  /** Selected HTTP capabilities independent of ticket retrieval or Ask. The selecting root owns their lifecycle. */
  readonly person_http_runtime_factory?: (authentication: Pick<PersonIdentitySessionApplication, 'authenticateAccess'>, resources: PersonHttpRuntimeResourcesV1) => PersonHttpRuntimeV1;
  /** Selected capabilities; adding a provider does not add a runtime or Ask slot. */
  readonly live_connectors?: readonly PersonLiveConnectorDefinitionV1[];
  /**
   * Staging-only research evaluation endpoint (research loop evaluation v1).
   * Composed only for the staging Authority origin and only with the answer model.
   */
  readonly research_eval_v1?: true;
  /** Staging only: the SDK research driver for trigger research (Ask routes get theirs from the generation binding). */
  readonly research_background_driver?: import('@echo-brain/organization-authority-kernel/answer-composition/agentic-ask-v1').AgenticResearchDriverV1;
  /** Historical record protocol projection, independent of live ingress. */
  readonly record_approver?: RecordApproverProjectorV1;
  /**
   * The record codecs the Authority appends with. Ask's evidence desk reads
   * approved records through them; without them the Authority's own list is used.
   */
  readonly record_input_codecs?: import("@echo-brain/organization-protocol").RecordInputCodecRegistryV4;
  readonly core_runtime_observation?: CoreRuntimeObservationScopeV1;
  readonly oidc_provider?: PersonSessionOidcAuthorizationProvider;
  readonly external_identity_runtime_bundle?: PersonExternalIdentityRuntimeBundleV1;
  /** Always bound by `openOrganizationAuthorityRuntime`. */
  readonly answer_composition_generation: AnswerCompositionGenerationBindingV1;
  /** Background-priority model port for trigger research; it uses the Ask port when absent. */
  readonly answer_composition_background?: AnswerCompositionGenerationBindingV1["structured_output"];
}

/** Recover personal writes before search startup, then attach the API's authenticated sessions. */
export function preparePersonHttpRuntimeV1(factory: OrganizationAuthorityApiRuntimeDependencies['person_http_runtime_factory'], resources: PersonHttpRuntimeResourcesV1) {
  if (factory === undefined) return undefined;
  let sessions: Pick<PersonIdentitySessionApplication, 'authenticateAccess'> | undefined;
  const runtime = factory({ authenticateAccess(input) {
    if (sessions === undefined) throw new AuthorityOperationError('unavailable', 'Person API is starting');
    return sessions.authenticateAccess(input);
  } }, resources);
  let closed = false;
  const close = () => { if (!closed) { closed = true; runtime.close(); } };
  return { processing: runtime.processing, close,
    attach(authentication: Pick<PersonIdentitySessionApplication, 'authenticateAccess'>, current: PersonHttpRuntimeResourcesV1): PersonHttpRuntimeV1 {
      if (closed || sessions !== undefined || canonicalSha256(current.coordinates) !== canonicalSha256(resources.coordinates)) throw new Error('Personal runtime cannot be rebound');
      sessions = authentication; return { ...runtime, close };
    },
  };
}

/**
 * Where an Ask's drafted follow-ups are saved: each as the asker's own unsent card (ADR-0053), then, with meeting capture,
 * the ones about a meeting of the asker's filed on it (ADR-0059).
 */
function draftSinks(save: (authorization: PersonAccessAuthorization) => AskFollowUpSinkV1,
  file: PersonHttpRuntimeV1['fileMeetingTasks']): (authorization: PersonAccessAuthorization) => AskFollowUpSinkV1 {
  if (file === undefined) return save;
  return (authorization) => {
    const sink = save(authorization);
    return { save(drafts) { sink.save(drafts); file(authorization, drafts); } };
  };
}

export interface RunningOrganizationAuthorityApiRuntime {
  readonly address: AddressInfo;
  /** Stops ingress immediately while lifecycle-owned work retains its handles. */
  stopAcceptingRequests?(): void;
  close(): Promise<void>;
}

/**
 * Opens the Organization Authority HTTP API and its request-serving database
 * handles. It verifies lineage before opening Authority writeable and never
 * imports installation, migration, or background-worker lifecycle behavior.
 */
export async function startOrganizationAuthorityApiRuntime(
  config: OrganizationAuthorityApiRuntimeConfig,
  dependencies: OrganizationAuthorityApiRuntimeDependencies,
): Promise<RunningOrganizationAuthorityApiRuntime> {
  if (
    !Number.isSafeInteger(config.port) ||
    config.port < 1 ||
    config.port > 65_535
  ) {
    throw new Error("Organization Authority API port is invalid");
  }
  validateOrganizationAuthorityOrigin(config.authority_url);
  if (
    config.oidc.redirect_uri !==
    `${config.authority_url}/v2/session/oidc/callback`
  ) {
    throw new Error(
      "Person OIDC redirect URI must match the public Authority callback",
    );
  }
  const connectorDefinitions = personLiveConnectorDefinitionsV1(dependencies);
  const lineage = verifyAuthorityStateLineage(config.state_directory);
  // Do not contact an OIDC provider merely to bind the local API runtime.
  // Discovery is deferred until the initial owner begins an OIDC login.
  const provider =
    dependencies.oidc_provider ??
    new LazyPersonSessionOidcProvider(() =>
      OpenIdClientPersonSessionProvider.discover({
        configuration: config.oidc,
        client_authentication: config.client_authentication,
      }),
    );
  const database = openAuthorityDatabase(
    join(config.state_directory, "authority.sqlite"),
    { fileMustExist: true },
  );
  let documentWorker: ReturnType<typeof startPersonDocumentProcessingV1> | undefined;
  let recordDatabase:
    ReturnType<typeof openOrganizationRecordDatabase> | undefined;
  let externalIdentity:
    | OpenedPersonExternalIdentityRuntimeV1
    | undefined;
  const liveConnectors: { readonly definition: PersonLiveConnectorDefinitionV1; readonly runtime: OpenedPersonLiveConnectorV1 }[] = [];
  let personHttp: ReturnType<NonNullable<OrganizationAuthorityApiRuntimeDependencies['person_http_runtime_factory']>> | undefined;
  try {
    recordDatabase = openOrganizationRecordDatabase(
      join(config.state_directory, "record-log.sqlite"),
      { fileMustExist: true },
    );
    const repository = new SqlitePersonSessionRepository(database);
    const metadata = repository.read((transaction) => transaction.metadata());
    if (
      metadata.authority_id !== lineage.root.authority_id ||
      metadata.organization_id !== lineage.root.organization_id
    ) {
      throw new Error(
        "Organization Authority API metadata differs from verified lineage",
      );
    }
    const crypto = new NodePersonSessionCrypto(config.pkce_sealing_key);
    const sessions = new PersonIdentitySessionApplication(
      repository,
      config.oidc,
      {
        clock: new SystemAuthorityClock(),
        random: crypto,
        hash: crypto,
        pkce_sealer: crypto,
        oidc_provider: provider,
      },
    );
    sessions.expireOidcLoginAttempts({ limit: 1000 });
    const projectRepository = new SqliteProjectContextRepositoryV1(database);
    const memberships = { membership: (id: string) => repository.read((transaction) => transaction.membership(id)) };
    const authorizeLiveProject = (access_token: string, project_id: string) => {
      const person = sessions.authenticateAccess({ access_token });
      const id = validateProjectIdV1(project_id);
      return projectRepository.withReadTransaction(transaction => {
        const snapshot = transaction.captureAuthorization(person, { operation: 'project_read_v2', project_id: id });
        const grant = snapshot.grants.find(value => value.project_id === id);
        if (grant === undefined) throw new AuthorityOperationError('unauthorized', 'Project access is unavailable');
        return Object.freeze({ role: grant.role, authorization_sha256: canonicalSha256(grant) });
      });
    };
    /**
     * The current names of those projects the asker can see, read locally in one read transaction with no release (research
     * tool contract v1): a tool container names the ECHO projects mapped to it, and is refused once one of them changes.
     */
    const projectNames: PersonContextProjectNamesV1 = (access_token, project_ids) => {
      const wanted = new Set(project_ids);
      const person = sessions.authenticateAccess({ access_token });
      return projectRepository.withReadTransaction(transaction => {
        const snapshot = transaction.captureAuthorization(person, { operation: 'project_list_v2' });
        const names = new Map<string, string>();
        for (const status of ['active', 'archived'] as const) {
          for (const project of everyProjectPageV1(paging => transaction.listProjectsV2(snapshot, { status, ...paging }))) {
            if (wanted.has(project.project_id)) names.set(project.project_id, project.name);
          }
        }
        return names;
      });
    };
    personHttp = dependencies.person_http_runtime_factory?.(sessions, { database, record: recordDatabase, meeting_generation: dependencies.answer_composition_generation,
      coordinates: { authority_id: metadata.authority_id, organization_id: metadata.organization_id, state_lineage_id: lineage.root.state_lineage_id } });
    for (const definition of personLiveConnectorDefinitionsV1({ live_connectors: [...connectorDefinitions, ...personHttp?.live_connectors ?? []] })) {
      liveConnectors.push({ definition, runtime: definition.open(sessions, authorizeLiveProject, projectNames) });
    }
    const liveSources: readonly PersonLiveConnectorSourceV1[] = liveConnectors.map(({ definition, runtime }) => ({
      descriptor: definition.descriptor, scopes: definition.scopes, application: runtime.application,
    }));
    externalIdentity = dependencies.external_identity_runtime_bundle?.open({
      state_directory: config.state_directory,
      authority_id: metadata.authority_id,
      organization_id: metadata.organization_id,
      state_lineage_id: lineage.root.state_lineage_id,
      authentication: {
        authenticateAccess: (input) => sessions.authenticateAccess(input),
      },
      membership_type: (input) => {
        const membership = repository.read((transaction) =>
          transaction.membership(input.membership_id),
        );
        if (
          membership === undefined ||
          membership.principal_id !== input.principal_id ||
          membership.status !== "active"
        ) {
          throw new Error("active Person membership is unavailable");
        }
        return membership.membership_type;
      },
      membership_active: (input) => {
        const membership = repository.read((transaction) =>
          transaction.membership(input.membership_id),
        );
        return membership?.principal_id === input.principal_id && membership.status === "active";
      },
    });
    const readAudit = new SqlitePersonRecordReadAuditV1(database);
    const captureProjects = createRecordProjectAuthorizationV1(projectRepository);
    const originals = new SqlitePersonOriginalContextRetrievalV1(database, sessions, metadata.organization_id);
    const recordSearch = createPersonRecordSearchRouteV1({
      record_input_codecs: dependencies.record_input_codecs ?? AUTHORITY_RECORD_INPUT_CODECS_V1,
      state_directory: config.state_directory,
      authority_id: metadata.authority_id,
      organization_id: metadata.organization_id,
      state_lineage_id: lineage.root.state_lineage_id,
      retrieval_contract_sha256: readableSearchGenerationContractV1().retrieval_contract_sha256,
      sessions,
      authority: database,
      record: recordDatabase,
      audit: readAudit,
      capture_projects: captureProjects,
      ...personMeetingReleaseOptionsV1({
        record_approver: dependencies.record_approver,
        memberships,
      }),
    });
    const documents = new SqlitePersonDocumentRepositoryV1(database);
    const originalItems = new SqlitePersonOriginalItemsV1(database, sessions, metadata.organization_id);
    const personTools = async (token: string) => [
      ...await (personHttp?.tools?.(token) ?? []),
      ...await (externalIdentity?.tools(token) ?? Promise.resolve([])),
      ...(await Promise.all(liveConnectors.map(({ runtime }) => runtime.tools?.(token) ?? []))).flat(),
    ];
    documentWorker = startPersonDocumentProcessingV1(documents,new SqlitePersonTextSourceInboxV1(database),{
      on_failure: event => console.error(JSON.stringify(event)),
    });
    const answerOptions = {
      authority_id: metadata.authority_id, organization_id: metadata.organization_id, state_lineage_id: lineage.root.state_lineage_id,
      sessions, originals, records: recordSearch,
      memberships,
      model: dependencies.answer_composition_generation.structured_output,
      generation: dependencies.answer_composition_generation.generation,
      ...(dependencies.answer_composition_generation.research_driver === undefined ? {} : { research_driver: dependencies.answer_composition_generation.research_driver }),
      audit: new SqlitePersonAgenticAskAuditV1(database),
    };
    const items = new SqliteImpactItemsV1(database);
    const people = new SqliteOpenItemPeopleV1(database);
    const runs = new SqliteTriggerRunsV1(database);
    // The change check (ADR-0036) needs no answer model: it reads only the database, in one read transaction, including the
    // caller's own impact checks (their states fold into reviews and set the pace).
    const reviewStatuses = personHttp?.reviewStatuses?.bind(personHttp);
    const personChanges = createPersonChangesV1({
      database, sessions, projects: projectRepository, items, people, records: recordSearch, runs,
      ...(reviewStatuses === undefined ? {} : { reviews: reviewStatuses }),
    });
    // Project activity (Ask timeline v1, C2) reads the same way: only the database, in one read transaction.
    const activityRows = new SqlitePersonProjectActivityV1(database);
    const projectActivity = createPersonProjectActivityV1({
      database, sessions, projects: projectRepository, originals: activityRows, approvals: activityRows, items, people, records: recordSearch,
    });
    // The Ask source check (ADR-0047) needs no answer model either: the database in one read transaction, then each connected
    // tool's own check through the caller's connection.
    const askCheck = createPersonAskCheckV1({
      database, sessions, projects: projectRepository, records: recordSearch, originals, items, people,
      live: liveConnectors.flatMap(({ runtime }) => (runtime.checks === undefined ? [] : [runtime.checks])),
    });
    const projectContext = createProjectContextApplicationV1({
      authenticate: accessToken => sessions.authenticateAccess({ access_token: accessToken }),
      repository: projectRepository,
    });
    // Ask's V8 answer reads ECHO's shared follow-ups as Home shows them (ADR-0040), and the asker's projects, people and
    // tools as the project pages and the tools page show them (research tool contract v1), each release audited without
    // content.
    const followUps = { runs, items, people, records: recordSearch };
    const workspace = { projects: projectContext, grants: personWorkspaceGrantsV1(projectRepository), people, tools: personTools };
    // The staging research evaluation asks a question as `/v7` does, on the same sources.
    const researchEval = dependencies.research_eval_v1 === true && config.authority_url === STAGING_AUTHORITY_ORIGIN_V1
      ? createPersonResearchEvalV1({ ...answerOptions, live_sources: liveSources, follow_ups: followUps, workspace })
      : undefined;
    const owners = liveConnectors.find(({ runtime }) => runtime.owners !== undefined)?.runtime.owners;
    const triggerRuns: PersonTriggerRunsHttpApplicationV1 = Object.freeze({
      ...createPersonTriggerRunsV1({
        runs, sessions, records: recordSearch, bindDesk: bindPersonLiveEvidenceDeskV1, bind_options: answerOptions, live_sources: liveSources,
        research: ({ desk, context }) => createAgenticResearchV1({ ...(dependencies.research_background_driver === undefined ? {} : { research_driver: dependencies.research_background_driver }), desk, model: dependencies.answer_composition_background ?? answerOptions.model, generation: answerOptions.generation, audit: answerOptions.audit.forRequest(context) }),
        items, people, ...(owners === undefined ? {} : { owners }),
      }),
      ...createPersonOpenItemsV1({ ...(personHttp?.meetingOrigin ? { meetingOrigin: personHttp.meetingOrigin } : {}), sessions, runs, items, people, records: recordSearch, bindDesk: bindPersonLiveEvidenceDeskV1, bind_options: answerOptions, live_sources: liveSources }),
    });
    let closing = false;
    const server = createOrganizationAuthorityHttpServer({
      is_closing: () => closing,
      descriptor: metadata.descriptor,
      sessions,
      oidc_provider: provider,
      expected_issuer: config.oidc.issuer,
      ...(dependencies.core_runtime_observation === undefined ? {} : { core_runtime_observation: dependencies.core_runtime_observation }),
      person_record_read: createPersonRecordReadRouteV1({
        authority_id: metadata.authority_id,
        organization_id: metadata.organization_id,
        state_lineage_id: lineage.root.state_lineage_id,
        sessions,
        records: new PersonRecordReaderV1(recordDatabase),
        capture_projects: captureProjects,
        record_approver: dependencies.record_approver,
        memberships,
        audit: readAudit,
      }),
      person_record_search: recordSearch,
      person_tool_connections: [
        ...liveConnectors.flatMap(({ runtime }) => runtime.connection_http === undefined ? [] : [runtime.connection_http]),
        ...(personHttp?.applications ?? []),
      ],
      person_source_evidence: createPersonSourceEvidenceRouteV1({ originals }),
      // Outside the answer-model gate: listing and opening never call a model.
      person_list: createPersonListRouteV1({
        organization_id: metadata.organization_id,
        sessions,
        directory: new SqlitePersonListDirectoryV1(database),
        originals: originalItems,
        meetings: recordSearch,
      }),
      // Agentic Ask is the only Ask (ADR-0022), on `/v7`. The request catalog contains local context even when no external
      // source is configured.
      // An answer's writer may draft follow-ups (ADR-0053): each is saved, once the answer is released, as the asker's own
      // unsent open item. Only this route saves them; the research evaluation drafts none.
      // A request's previous turn goes through the Ask source check before any model reads it (ADR-0047).
      person_answer_v7: createPersonLiveAnswerRouteV1({
        ...answerOptions, live_sources: liveSources, follow_ups: followUps, workspace, previous_check: askCheck,
        follow_up_drafts: draftSinks(createAskFollowUpSinksV1({ items, people }), personHttp?.fileMeetingTasks),
        ...(personHttp?.meetingTitle === undefined ? {} : { meeting_title: personHttp.meetingTitle }),
      }),
      ...(researchEval === undefined ? {} : { person_research_eval: researchEval }),
      person_trigger_runs: triggerRuns,
      person_ask_check: askCheck,
      person_changes: personChanges,
      person_project_activity: projectActivity,
      ...(dependencies.document_reviews_v1 ? { person_document_reviews: createPersonDocumentReviewsV1({
        database, documents, originalItems, answerOptions, onSaved: () => documentWorker?.wake(),
      }) } : {}),
      person_documents: createPersonDocumentApplicationV1({
        authenticate: accessToken => sessions.authenticateAccess({ access_token: accessToken }),
        repository: documents,
        on_original_saved: () => documentWorker?.wake(),
      }),
      document_upload_staging: createPersonDocumentUploadStagingV1(),
      project_context: projectContext,
      person_employees: createPersonEmployeeHttpApplication(
        new PersonEmployeeLifecycleApplication(sessions, {
          next(prefix) {
            return `${prefix}_${randomUUID()}`;
          },
        }, {
          endMembershipLinks: (membership) => externalIdentity?.endMembershipLinks(membership),
        }),
      ),
      person_tools: createPersonToolsHttpApplicationV4({
        authenticate: (access_token) => sessions.authenticateAccess({ access_token }),
        tools: personTools,
      }),
      ...(externalIdentity === undefined
        ? {}
        : { person_external_identity_link: externalIdentity.application }),
    });
    server.listen(config.port, config.host);
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string")
      throw new Error("Organization Authority API did not bind TCP");
    let serverClosed: Promise<unknown> | undefined;
    const stopAcceptingRequests = (): void => {
      closing = true;
      if (serverClosed !== undefined || !server.listening) return;
      serverClosed = once(server, "close");
      server.close();
    };
    return {
      address,
      stopAcceptingRequests,
      close: async () => {
        stopAcceptingRequests();
        researchEval?.close();
        triggerRuns.close();
        await Promise.all([serverClosed, documentWorker?.close()]);
        for (const { runtime } of [...liveConnectors].reverse()) runtime.close();
        personHttp?.close();
        externalIdentity?.close();
        recordDatabase?.close();
        database.close();
      },
    };
  } catch (error) {
    await documentWorker?.close();
    for (const { runtime } of [...liveConnectors].reverse()) runtime.close();
    personHttp?.close();
    externalIdentity?.close();
    recordDatabase?.close();
    database.close();
    throw error;
  }
}
