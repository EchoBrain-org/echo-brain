import { once } from 'node:events';
import { expect, vi } from 'vitest';
import { canonicalSha256 } from '@echo-brain/federation-protocol';
import { createPersonAskProgressDecoderV3, type PersonAnswerResponseV8 } from '@echo-brain/organization-api';
import type { StructuredGenerationInput, StructuredGenerationPort } from '@echo-brain/organization-authority-kernel/answer-composition/structured-generation-v1';
import type { PersonLiveEvidenceSourceV1 } from '@echo-brain/organization-authority-kernel/shared/person-live-evidence-v1';
import { SqlitePersonAgenticAskAuditV1 } from '../../src/adapters/persistence/sqlite/person-agentic-ask-audit-v1.js';
import { SqlitePersonOriginalContextRetrievalV1 } from '../../src/adapters/persistence/sqlite/person-original-context-retrieval-v1.js';
import { SqlitePersonSessionRepository } from '../../src/adapters/persistence/sqlite/sqlite-person-session-repository.js';
import { JIRA_LIVE_CONNECTOR_V1 } from '../../src/composition/person-live-connector-registry-v1.js';
import { createPersonAskCheckV1 } from '../../src/composition/person-ask-check-v1.js';
import { SqliteProjectContextRepositoryV1 } from '../../src/adapters/persistence/sqlite/project-context-v1.js';
import { CLOUD } from './open-items.js';
import { createPersonLiveAnswerRouteV1, type CreatePersonLiveAnswerRouteOptionsV1 } from '../../src/composition/person-live-answer-route-v1.js';
import { PersonRecordSearchIndexLagV1 } from '../../src/composition/person-record-search-route.js';
import { createOrganizationAuthorityHttpServer, type OrganizationAuthorityHttpServerOptions } from '../../src/presentation/organization-authority-http-server.js';
import { authorityHttpServerOptions } from './authority-http-server.js';
import type { FixturePerson, OpenItemsFixtureV1 } from './open-items.js';

/** The streamed Ask route over HTTP, behind the real server, over the open-items Authority state (ADR-0039, ADR-0040). */

type Server = ReturnType<typeof createOrganizationAuthorityHttpServer>;
const servers: Server[] = [];
const empty = Object.freeze({ items: Object.freeze([]), truncated: false, receipt_digests: Object.freeze([]) });

/** Closes every server a test started; each test file runs it after each test. */
export async function closeAskServers(): Promise<void> {
  for (const server of servers.splice(0)) { const closed = once(server, 'close'); server.close(); server.closeAllConnections(); await closed; }
}

/** The live Ask's options as the runtime composes them: Jira opened as the fixture's desk opens it, and the follow-up sources. */
export function liveAskOptions(f: OpenItemsFixtureV1, model: StructuredGenerationPort): CreatePersonLiveAnswerRouteOptionsV1 {
  const sessions = f.openItemsOptions.sessions;
  const jira = (name: FixturePerson): PersonLiveEvidenceSourceV1 => ({
    tool_id: 'jira', search: vi.fn(async () => empty as never), open: vi.fn(async () => empty as never), list: vi.fn(async () => empty as never),
    openCitation: vi.fn(async ({ citation }) => f.openCitation(name, citation as never) as never), revalidate: vi.fn(async () => {}), assertCurrent: vi.fn(() => {}),
  });
  const repository = new SqlitePersonSessionRepository(f.db);
  return {
    authority_id: 'authority', organization_id: f.person.organization_id, state_lineage_id: 'lineage',
    sessions: sessions as never, originals: new SqlitePersonOriginalContextRetrievalV1(f.db, sessions, f.person.organization_id),
    records: { initializeDesk() { throw new PersonRecordSearchIndexLagV1(); } } as never,
    model, generation: { generation_adapter_id: 'fixture', planner_model: 'fixture', answer_model: 'fixture', timeout_ms: 1_000, context_tokens: 32_768, max_output_tokens: 8_000 },
    audit: new SqlitePersonAgenticAskAuditV1(f.db),
    memberships: { membership: (id: string) => repository.read(transaction => transaction.membership(id)) },
    live_sources: [{ ...JIRA_LIVE_CONNECTOR_V1, application: { source: async ({ access_token }) => jira(access_token as FixturePerson) } }],
    follow_ups: { runs: f.runs, items: f.items, people: f.directory, records: f.records, on_live_failure: () => {} },
    // A previous turn goes through the real Ask source check; the fixture's Jira lets each person read the tickets it opens.
    previous_check: createPersonAskCheckV1({
      database: f.db, sessions, projects: new SqliteProjectContextRepositoryV1(f.db), records: f.records,
      originals: new SqlitePersonOriginalContextRetrievalV1(f.db, sessions, f.person.organization_id), items: f.items, people: f.directory,
      live: [{ kind: 'ticket', tool_id: 'jira', external_scope_id: CLOUD, readable: async ({ ticket_ids }) => new Set(ticket_ids) }],
    }),
  };
}

type StepPrompt = { readonly question?: string; readonly asked_by?: string; readonly source_catalog?: readonly { readonly source: string }[];
  readonly last_results?: readonly { readonly tool: string; readonly args?: { readonly owner?: string }; readonly items?: readonly string[]; readonly results?: readonly string[] }[] };

/**
 * A planner that does what "my open tasks" asks: it lists the asker's open follow-ups (`asked_by`, as the route names
 * them), runs any `probes` steps, opens the first follow-up the owner list returned, and finishes on it. The writer
 * states one sentence from it; `on_answer` runs inside the writer call. `reset` starts the next Ask from its first step.
 */
export function myOpenTasksPlanner(probes: readonly (readonly unknown[])[] = [], options: { readonly on_answer?: () => void } = {}) {
  const steps: StepPrompt[] = [];
  const writer: string[] = [];
  const catalogs: string[][] = [];
  let first = 0;
  let mine: string | undefined;
  const model: StructuredGenerationPort = { async generate(input: StructuredGenerationInput) {
    const prompt = JSON.parse(input.user_prompt) as StepPrompt & { readonly evidence?: readonly { readonly id: string }[] };
    if ((input.schema.properties as Readonly<Record<string, unknown>>).blocks !== undefined) {
      writer.push(input.user_prompt);
      options.on_answer?.();
      return { blocks: [{ block: 'answer', sentences: [{ text: 'Your open follow-up is on the launch ticket.', evidence: [prompt.evidence![0]!.id] }] }], not_found: [] };
    }
    if (prompt.source_catalog !== undefined) catalogs.push(prompt.source_catalog.map(entry => entry.source));
    steps.push(prompt);
    mine ??= prompt.last_results?.find(result => result.tool === 'list' && result.args?.owner !== undefined)?.items?.[0];
    const index = steps.length - 1 - first;
    const actions = index === 0 ? [{ tool: 'list', args: { source: 'follow_ups', owner: prompt.asked_by, status: 'open' } }]
      : index <= probes.length ? probes[index - 1]!
        : index === probes.length + 1 && mine !== undefined ? [{ tool: 'open', args: { id: mine } }]
          : [{ tool: 'finish', args: {} }];
    const found = actions[0] !== undefined && (actions[0] as { readonly tool: string }).tool === 'finish' && mine !== undefined;
    return { parts: [{ question: prompt.question!, notes: 'PLANNER-CANARY', needs: [{ need: 'Open follow-ups', status: found ? 'found' : 'open', evidence: found ? [mine] : [] }] }], actions };
  } };
  return { model, steps, writer, catalogs, seen: () => [...steps.map(step => JSON.stringify(step)), ...writer].join('\n'),
    reset() { first = steps.length; mine = undefined; } };
}

/** Serves the given person routes behind the real server; its origin. */
export async function serveAsk(routes: Partial<OrganizationAuthorityHttpServerOptions>): Promise<string> {
  const server = createOrganizationAuthorityHttpServer(authorityHttpServerOptions(routes));
  servers.push(server); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); if (address === null || typeof address === 'string') throw new Error('address unavailable');
  return `http://127.0.0.1:${address.port}`;
}

export const v7 = (f: OpenItemsFixtureV1, model: StructuredGenerationPort) => serveAsk({ person_answer_v7: createPersonLiveAnswerRouteV1(liveAskOptions(f, model)) });

export const ticket = {
  citation: { kind: 'ticket' as const, tool_id: 'jira', external_scope_id: CLOUD, ticket_id: '10012', permalink: 'https://echo-fixture.atlassian.net/browse/ECHO-12', text_sha256: canonicalSha256('ECHO-12 text') },
  kind: 'ticket' as const, label: 'ECHO-12: Launch checklist', visibility: 'only_me' as const,
};

/** Research that makes the `first` call, opens the first item it finds and finishes on it; the writer states `text` from it. An item given opened ends it at once. */
export function fromOpened(text = 'ECHO-12 ships on Oct 30.', first: { readonly tool: string; readonly args: object } = { tool: 'search', args: { query: 'ECHO-12' } }) {
  const steps: Record<string, unknown>[] = [];
  const writer: StructuredGenerationInput[] = [];
  return { steps, writer, generate: vi.fn(async (input: StructuredGenerationInput) => {
    const prompt = JSON.parse(input.user_prompt) as { readonly question: string; readonly last_results?: readonly { readonly items?: readonly string[]; readonly results?: readonly string[] }[];
      readonly opened?: readonly { readonly id: string }[]; readonly evidence?: readonly { readonly id: string }[] };
    if ((input.schema.properties as Readonly<Record<string, unknown>>).blocks !== undefined) {
      writer.push(input);
      return { blocks: [{ block: 'answer', sentences: [{ text, evidence: [prompt.evidence![0]!.id] }] }], not_found: [] };
    }
    steps.push(prompt);
    const [opened] = prompt.opened ?? [];
    const found = prompt.last_results?.[0];
    const hit = found?.items?.[0] ?? found?.results?.[0];
    return { parts: [{ question: prompt.question, notes: '', needs: [{ need: 'the answer', status: opened === undefined ? 'open' : 'found', evidence: opened === undefined ? [] : [opened.id] }] }],
      actions: [opened !== undefined ? { tool: 'finish', args: {} } : hit !== undefined ? { tool: 'open', args: { id: hit } } : first] };
  }) };
}

/** Mina leaves project A: her membership is revoked as of the fixture's clock. */
export const leave = (f: OpenItemsFixtureV1) => f.db.prepare("UPDATE authority_project_memberships_v1 SET status='revoked',revoked_at=? WHERE project_id=? AND membership_id=? AND status='active'")
  .run(f.clock().toISOString(), f.projectA, f.membership('mina'));

/**
 * A client's Ask of `question` on `path` as `token` (Mina unless told otherwise); `headers` adds headers, and `body`
 * replaces the request. Every Ask streams.
 */
export function askClient(defaults: { readonly path: string; readonly question: string; readonly token?: string }) {
  return (base: string, input: { readonly path?: string; readonly token?: string; readonly body?: unknown; readonly signal?: AbortSignal;
    readonly headers?: Readonly<Record<string, string>> } = {}) => fetch(`${base}${input.path ?? defaults.path}`, {
    method: 'POST', ...(input.signal === undefined ? {} : { signal: input.signal }),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${input.token ?? defaults.token ?? 'mina'}`, ...input.headers },
    body: JSON.stringify(input.body ?? { schema_version: 3, question: defaults.question }),
  });
}

/** The answer a streamed Ask ended with; any other end fails the test. */
export async function streamedAnswer(response: Response): Promise<PersonAnswerResponseV8> {
  expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
  const last = decodeAll(createPersonAskProgressDecoderV3(), await response.text()).at(-1);
  if (last?.type !== 'answer') throw new Error(`the Ask ended with ${JSON.stringify(last)}`);
  return last.response;
}

/**
 * Any reply as a status and a body: a JSON reply as it is, and a streamed Ask as its terminal event, the answer at 200
 * or the error at the status it carries, as a JSON error would be.
 */
export async function askReply(response: Response): Promise<{ readonly status: number; readonly body: Record<string, any> }> {
  if (!/^text\/event-stream/.test(response.headers.get('content-type') ?? '')) return { status: response.status, body: await response.json() as Record<string, any> };
  const last = decodeAll(createPersonAskProgressDecoderV3(), await response.text()).at(-1);
  if (last?.type === 'answer') return { status: 200, body: last.response as unknown as Record<string, any> };
  if (last?.type === 'error') return { status: last.status, body: { error: last.error } };
  throw new Error(`the Ask ended with ${JSON.stringify(last)}`);
}

/** A failure before the stream starts is the ordinary JSON error. */
export async function expectJsonAskError(ask: ReturnType<typeof askClient>, base: string): Promise<void> {
  const unauthenticated = await ask(base, { token: 'stranger' });
  expect([unauthenticated.status, unauthenticated.headers.get('content-type')]).toEqual([401, 'application/json; charset=utf-8']);
  await expect(unauthenticated.json()).resolves.toEqual({ error: { code: 'unauthorized', message: 'request failed' } });
}

export function decodeAll<E>(decoder: { push(text: string): Iterable<E>; end(): unknown }, text: string): readonly E[] {
  const events = [...decoder.push(text)];
  decoder.end();
  return events;
}

export const auditBodies = (f: OpenItemsFixtureV1, kind: string) => (f.db.prepare("SELECT body_json FROM authority_person_read_decision_audit_v2 WHERE context_kind = 'answer_composition'").all() as { body_json: string }[])
  .map(row => JSON.parse(row.body_json) as Record<string, unknown>).filter(body => body.kind === kind);
