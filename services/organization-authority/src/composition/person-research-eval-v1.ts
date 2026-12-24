import { randomUUID } from 'node:crypto';
import { validatePersonImpactCardV1, type PersonResearchEvalReadResponseV1 } from '@echo-brain/organization-api';
import {
  AGENTIC_RESEARCH_BUDGETS_V1,
  AgenticAskStalledErrorV1,
  createAgenticAskV5,
  createAgenticResearchV1,
  type AgenticResearchResultV1,
  type AgenticResearchDriverV1,
} from '@echo-brain/organization-authority-kernel/answer-composition/agentic-ask-v1';
import { AGENTIC_TRIGGER_DEFINITIONS_V1 } from '@echo-brain/organization-authority-kernel/answer-composition/agentic-trigger-definitions-v1';
import { AuthorityOperationError, type AuthorityErrorCode } from '@echo-brain/organization-authority-kernel/domain/errors';
import type { PersonAskScopeV2 } from '../application/ports/person-original-context-retrieval-v1.js';
import { askerOf, personAskRequestContextV1, scopeOf } from './person-answer-v3-route.js';
import { bindPersonLiveEvidenceDeskV1, type CreatePersonLiveAnswerRouteOptionsV1 } from './person-live-answer-route-v1.js';
import { personRecordRunScopeV1, type PersonRecordProjectsV1 } from './person-record-search-route.js';
import type { PersonResearchEvalHttpApplicationV1 } from '../presentation/person-research-eval-http-application.js';
import { observePersonResearchV1 } from './person-research-observation-v1.js';
import { taskLiveSourcesV1 } from './person-open-items-v1.js';

export type { PersonResearchEvalHttpApplicationV1 } from '../presentation/person-research-eval-http-application.js';

const PURGE_INTERVAL_MS = 60_000;
export const RETAINED_RESULT_TTL_MS_V1 = 15 * 60_000;
/** A lost response can be read again. */
export const RETAINED_RESULT_REREAD_MS_V1 = 60_000;

export interface CreatePersonResearchEvalOptionsV1 extends CreatePersonLiveAnswerRouteOptionsV1 {
  /** Local/operator composition only: never selected from a Person request. */
  readonly research_driver?: AgenticResearchDriverV1;
  readonly records: CreatePersonLiveAnswerRouteOptionsV1['records'] & PersonRecordProjectsV1;
  readonly now?: () => number;
}

type Run = {
  readonly owner: string;
  readonly controller: AbortController;
  status: 'running' | 'completed' | 'failed';
  expires_at: number;
  revalidate?: (signal?: AbortSignal) => Promise<unknown>;
  research?: AgenticResearchResultV1;
  ask?: NonNullable<PersonResearchEvalReadResponseV1['ask']>;
  rendered?: NonNullable<PersonResearchEvalReadResponseV1['rendered']>;
  error?: NonNullable<PersonResearchEvalReadResponseV1['error']>;
};

const FAILURE_MESSAGES: Readonly<Record<AuthorityErrorCode | 'timed_out', string>> = Object.freeze({
  conflict: 'The research run conflicted with another operation',
  invalid_request: 'The research run request was not valid for this evidence',
  invalid_output: 'A source returned output the research run could not use',
  not_found: 'Starting evidence is not available',
  stale_access_state: 'Access changed while research was running',
  unauthorized: 'The research run is not permitted for this evidence',
  rate_limited: 'A source rate limited the research run',
  quota_exceeded: 'A source quota stopped the research run',
  unavailable: 'The research run could not be completed',
  timed_out: 'The research run reached its deadline',
});

function recordScope(records: PersonRecordProjectsV1, access_token: string, citation: unknown): PersonAskScopeV2 {
  const record = citation as { readonly kind?: unknown; readonly record_sha256?: unknown } | undefined;
  if (record?.kind !== 'approved_record' || typeof record.record_sha256 !== 'string') throw new AuthorityOperationError('invalid_request', 'Research evaluation record is invalid');
  return personRecordRunScopeV1(records, access_token, record.record_sha256 as `sha256:${string}`);
}

function failure(error: unknown): NonNullable<Run['error']> {
  const code = error instanceof AgenticAskStalledErrorV1 ? 'timed_out' : error instanceof AuthorityOperationError ? error.code : 'unavailable';
  return Object.freeze({ code, message: FAILURE_MESSAGES[code] });
}

/**
 * Staging only. A result lives only in this process's memory until read once or until it expires; payloads stay out
 * of logs and durable audit.
 */
export function createPersonResearchEvalV1(options: CreatePersonResearchEvalOptionsV1): PersonResearchEvalHttpApplicationV1 {
  const now = options.now ?? (() => Date.now());
  const questionSources = options.live_sources ?? [];
  const taskSources = taskLiveSourcesV1(options.live_sources);
  const runs = new Map<string, Run>();
  const purge = () => {
    const current = now();
    for (const [id, run] of runs) if (run.status !== 'running' && run.expires_at <= current) runs.delete(id);
  };
  // Released text never outlives its expiry just because no further request arrives.
  const sweeper = setInterval(purge, PURGE_INTERVAL_MS);
  sweeper.unref?.();
  const ownerOf = (authorization: { readonly principal_id: string; readonly membership_id: string }) => `${authorization.principal_id}\u0000${authorization.membership_id}`;

  return Object.freeze<PersonResearchEvalHttpApplicationV1>({
    async start(input) {
      const authorization = options.sessions.authenticateAccess({ access_token: input.access_token });
      const owner = ownerOf(authorization);
      const request = input.request;
      const definition = AGENTIC_TRIGGER_DEFINITIONS_V1.find(value => value.name === request.trigger);
      if (definition === undefined) throw new AuthorityOperationError('invalid_request', 'Research evaluation trigger is not known');
      if (definition.scope === 'starting_only') throw new AuthorityOperationError('invalid_request', 'Use the dedicated review workflow for this trigger');
      const event = definition.parseEvent(request.input);
      // Checked as the widest scope would brief it; the run rebuilds its brief for the scope it reads.
      const defined = definition.brief(event, { kind: 'global' });
      // Ask's writer rebuilds the brief from the question, so anything more in a question brief would be dropped.
      if (defined.goal.kind === 'question' && defined.starting.length > 0) throw new AuthorityOperationError('invalid_request', 'Research evaluation brief is invalid');
      if (definition.scope === 'record_project' && request.project_id !== undefined) {
        throw new AuthorityOperationError('invalid_request', 'Research evaluation scope is invalid');
      }
      purge();
      if ([...runs.values()].some(run => run.owner === owner && run.status === 'running')) {
        throw new AuthorityOperationError('conflict', 'A research run is already running for this person');
      }
      const requested = definition.scope === 'requested' ? scopeOf(request) : undefined;
      const runId = `rr_${randomUUID()}`;
      const run: Run = { owner, controller: new AbortController(), status: 'running', expires_at: Number.POSITIVE_INFINITY };
      runs.set(runId, run);
      const context = personAskRequestContextV1(options, authorization, runId);
      const brief = request.budget === undefined ? defined : { ...defined, budget: AGENTIC_RESEARCH_BUDGETS_V1[request.budget] };
      const signal = run.controller.signal;
      // The run outlives this request: it is bound to its own controller, not the caller's connection.
      void observePersonResearchV1({ trigger: definition.name, run_id: runId, detached: true }, async () => {
        try {
          // Looked up with the person's own access before the desk exists; an unreadable record stops here.
          const scope = requested ?? recordScope(options.records, input.access_token, brief.starting[0]?.citation);
          // A task's brief can depend on its scope: an approved record in no project is searched, never listed.
          const scoped = { ...definition.brief(event, scope), budget: brief.budget };
          const question = brief.goal.kind === 'question';
          const desk = await bindPersonLiveEvidenceDeskV1(options, question ? questionSources : taskSources,
            { access_token: input.access_token, scope, signal, ask: question }, context);
          run.revalidate = readSignal => desk.revalidate({ ...(readSignal === undefined ? {} : { signal: readSignal }) });
          const asker = askerOf(options, authorization);
          const loopOptions = { desk, model: options.model, generation: options.generation, audit: options.audit.forRequest(context),
            ...(options.research_driver === undefined ? {} : { research_driver: options.research_driver }),
            ...(asker === undefined ? {} : { asker }),
          };
          const loop = createAgenticResearchV1(loopOptions);
          if (brief.goal.kind === 'question') {
            const output = await createAgenticAskV5(loopOptions).answerWithResearch({ question: brief.goal.question, budget: brief.budget, signal });
            run.research = output.research;
            run.ask = Object.freeze({ writer_evidence: output.writer_evidence, response: output.response });
          } else if (definition.renderer !== undefined) {
            const output = await loop.renderWithResearch({ trigger: definition.name, brief: scoped, renderer: definition.renderer, trigger_input: event, signal });
            run.research = output.research;
            run.rendered = validatePersonImpactCardV1(output.rendered);
          } else {
            run.research = await loop.research({ trigger: definition.name, brief: scoped, signal });
          }
          run.status = 'completed';
        } catch (error) {
          run.error = failure(error);
          run.status = 'failed';
          throw error;
        } finally {
          run.expires_at = now() + RETAINED_RESULT_TTL_MS_V1;
        }
      }).catch(() => undefined); // The terminal failure is retained above for its authenticated reader.
      return Object.freeze({ schema_version: 1 as const, kind: 'echo-person-research-eval-run-v1' as const, run_id: runId, status: 'running' as const });
    },
    async read(input) {
      const authorization = options.sessions.authenticateAccess({ access_token: input.access_token });
      purge();
      const run = runs.get(input.request.run_id);
      if (run === undefined || run.owner !== ownerOf(authorization)) throw new AuthorityOperationError('not_found', 'Research run is not available');
      const base = { schema_version: 1 as const, kind: 'echo-person-research-eval-result-v1' as const, run_id: input.request.run_id };
      if (run.status === 'running') return Object.freeze({ ...base, status: 'running' as const });
      if (run.status === 'failed') {
        // Failed evaluation reads contain only the closed error response.
        run.expires_at = Math.min(run.expires_at, now() + RETAINED_RESULT_REREAD_MS_V1);
        return Object.freeze({ ...base, status: 'failed' as const, error: run.error! });
      }
      // Access is rechecked before evidence leaves the Authority.
      try { await run.revalidate!(input.signal); }
      catch (error) {
        // Cancelling a read does not invalidate its source-access snapshot. A concrete denial still wins if cancellation
        // happens at the same time.
        const denied = error instanceof AuthorityOperationError && ['unauthorized', 'stale_access_state', 'not_found'].includes(error.code);
        if (!denied && input.signal?.aborted && (error === input.signal.reason || (error instanceof Error && error.name === 'AbortError'))) throw error;
        runs.delete(input.request.run_id);
        const failed = failure(error);
        return Object.freeze({ ...base, status: 'failed' as const,
          error: failed.code === 'unavailable' ? failure(new AuthorityOperationError('stale_access_state', 'Access cannot be checked')) : failed });
      }
      // A close or expiry while the access check was in flight must not revive a dropped result.
      if (runs.get(input.request.run_id) !== run || run.expires_at <= now()) throw new AuthorityOperationError('not_found', 'Research run is not available');
      // The fence may have used the operation's own session; the reader's must still hold at the release edge.
      try {
        if (ownerOf(options.sessions.authenticateAccess({ access_token: input.access_token })) !== run.owner) throw new AuthorityOperationError('unauthorized', 'Research run is not available');
      } catch (error) { runs.delete(input.request.run_id); throw error; }
      // Only a delivered result starts the short, non-extending reread window.
      run.expires_at = Math.min(run.expires_at, now() + RETAINED_RESULT_REREAD_MS_V1);
      return Object.freeze({ ...base, status: 'completed' as const, research: JSON.parse(JSON.stringify(run.research)) as Readonly<Record<string, unknown>>,
        ...(run.ask === undefined ? {} : { ask: run.ask }), ...(run.rendered === undefined ? {} : { rendered: run.rendered }) });
    },
    close() {
      clearInterval(sweeper);
      for (const run of runs.values()) if (run.status === 'running') run.controller.abort();
      runs.clear();
    },
  });
}
