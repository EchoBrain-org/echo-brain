import { randomUUID } from 'node:crypto';
import { canonicalSha256, sha256Digest } from '@echo-brain/federation-protocol';
import { detectPersonDocumentMediaTypeV1, validatePersonDocumentIdV1, validatePersonUploadContextId } from '@echo-brain/organization-api';
import { AgenticAskStalledErrorV1, createAgenticResearchV1 } from '@echo-brain/organization-authority-kernel/answer-composition/agentic-ask-v1';
import { DOCUMENT_REVIEW_MAX_BYTES_V1, DOCUMENT_UPDATE_TRIGGER_V1, type DocumentProposalV1 } from '@echo-brain/organization-authority-kernel/answer-composition/agentic-trigger-definitions-v1';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import type { EvidenceDeskItemV2, EvidenceDeskPortV2, EvidenceDeskResultV2 } from '@echo-brain/organization-authority-kernel/shared/evidence-desk-v2';
import { personAskRequestContextV1, type CreatePersonAnswerV3RouteOptions } from './person-answer-v3-route.js';
import { observePersonResearchV1 } from './person-research-observation-v1.js';

type ProposalOptions = Pick<CreatePersonAnswerV3RouteOptions, 'model' | 'generation' | 'audit' | 'authority_id' | 'organization_id' | 'state_lineage_id'>;
type ProposalInput = {
  actor: PersonAccessAuthorization;
  context_id: string;
  note: string;
  document_id: string;
  text: string;
  filename: string;
  recheck: () => void;
  signal: AbortSignal;
};

function evidence(kind: 'note' | 'document_passage', id: string, label: string, text: string, documentId?: `doc_${string}`): EvidenceDeskItemV2 {
  const source_sha256 = sha256Digest(text);
  const representation_sha256 = canonicalSha256({ kind, source_sha256, coverage: 'complete', purpose: 'document_update' });
  const citation = Object.freeze({
    kind: 'source_revision' as const,
    source_id: `source:${canonicalSha256({ kind, id }).slice(7)}` as const,
    revision_id: id,
    source_sha256,
    representation_sha256,
    anchor_sha256: canonicalSha256({ id, representation_sha256 }),
    ...(documentId === undefined ? {} : { document_id: documentId }),
  });
  return Object.freeze({ id, kind, label, text, visibility: 'only_me', citation, receipt_sha256: canonicalSha256({ kind, citation }) });
}

function bindDesk(input: ProposalInput, items: readonly EvidenceDeskItemV2[]): EvidenceDeskPortV2 {
  const check = (signal?: AbortSignal) => {
    input.signal.throwIfAborted();
    signal?.throwIfAborted();
    input.recheck();
  };
  const refuse = async () => { throw new AuthorityOperationError('unauthorized', 'This task can read only the selected note and document'); };
  return {
    scope: { kind: 'global' },
    live_sources: [],
    search: refuse,
    list: refuse,
    open: refuse,
    async openCitation({ citation, neighbours, signal }): Promise<EvidenceDeskResultV2> {
      check(signal);
      const fingerprint = canonicalSha256(citation);
      const item = items.find(item => canonicalSha256(item.citation) === fingerprint);
      if (item === undefined || (neighbours !== undefined && neighbours !== 0)) {
        throw new AuthorityOperationError('not_found', 'The exact starting evidence is unavailable');
      }
      return { items: [item], truncated: false, receipt_digests: [item.receipt_sha256] };
    },
    async revalidate({ signal }) {
      check(signal);
      return { checked_at: new Date().toISOString() };
    },
  };
}

export async function proposeDocumentChangeV1(options: ProposalOptions, input: ProposalInput): Promise<DocumentProposalV1> {
  input.signal.throwIfAborted();
  if (input.actor.organization_id !== options.organization_id) throw new AuthorityOperationError('unauthorized', 'Document review is unavailable');
  input.recheck();
  const bytes = Buffer.from(input.text);
  if (!input.note.trim() || /[\x00\p{Surrogate}]/u.test(input.note) || !input.text.trim() ||
      bytes.length > DOCUMENT_REVIEW_MAX_BYTES_V1 || bytes.toString('utf8') !== input.text) {
    return { kind: 'stopped', message: 'Review requires a complete note and a small UTF-8 Markdown document.' };
  }
  let contextId: string;
  let documentId: `doc_${string}`;
  try {
    contextId = validatePersonUploadContextId(input.context_id);
    documentId = validatePersonDocumentIdV1(input.document_id);
    if (detectPersonDocumentMediaTypeV1(bytes, input.filename) !== 'text/markdown') {
      return { kind: 'stopped', message: 'Choose a Markdown document.' };
    }
  } catch {
    return { kind: 'stopped', message: 'Choose an available note and a small UTF-8 Markdown document.' };
  }

  const note = evidence('note', contextId, 'Selected note', input.note);
  const document = evidence('document_passage', documentId, input.filename, input.text, documentId);
  const desk = bindDesk(input, [note, document]);
  const definition = DOCUMENT_UPDATE_TRIGGER_V1;
  const event = definition.parseEvent({ note: note.citation, document: document.citation });
  const context = personAskRequestContextV1(options, input.actor, `document_update_${randomUUID()}`);
  const loop = createAgenticResearchV1({ desk, model: options.model, generation: options.generation, audit: options.audit.forRequest(context) });
  try {
    const output = await observePersonResearchV1({ trigger: definition.name, run_id: context.request_id }, () => loop.renderWithResearch({
      trigger: definition.name, brief: definition.brief(event, desk.scope), renderer: definition.renderer!, trigger_input: event, signal: input.signal,
    }));
    return output.rendered;
  } catch (error) {
    input.signal.throwIfAborted();
    if (error instanceof AgenticAskStalledErrorV1) throw new AuthorityOperationError('unavailable', 'Document review stopped while checking evidence');
    throw error;
  }
}
