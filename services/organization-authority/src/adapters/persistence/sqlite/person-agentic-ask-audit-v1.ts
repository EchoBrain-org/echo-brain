import type { PersonLiveEvidenceAuditV1, PersonLiveEvidenceCitationV1 } from '@echo-brain/organization-authority-kernel/shared/person-live-evidence-v1';
import type { WorkspaceSourceDescriptorV1, WorkspaceSourceIdV1 } from '@echo-brain/organization-authority-kernel/shared/workspace-evidence-v1';
import { canonicalSha256, type Sha256Digest } from "@echo-brain/federation-protocol";
import type Database from "better-sqlite3";
import { appendAuditRowV1 } from "./audit-row-v1.js";
import type { AgenticAskAuditEntryV1, AgenticAskAuditPortV1 } from "@echo-brain/organization-authority-kernel/answer-composition/agentic-ask-v1";

export interface AgenticAskAuditRequestContextV1 {
  readonly authority_id: string;
  readonly organization_id: string;
  readonly state_lineage_id: string;
  readonly principal_id: string;
  readonly membership_id: string;
  readonly session_family_id: string;
  readonly request_id: string;
}

/** Content-free: an audit row never carries a title, name, phrase or decision text. */
interface PersonFollowUpReleaseV1 {
  readonly operation: 'search' | 'list' | 'open';
  readonly items: readonly { readonly item_id: string; readonly released_fields_sha256: Sha256Digest }[];
}
export interface PersonFollowUpReleaseAuditV1 {
  /** Must commit before the released bytes leave Layer 3. */
  record(release: PersonFollowUpReleaseV1): Sha256Digest;
}
/** Content-free: an audit row never carries a name, title or text. */
export interface PersonWorkspaceReleaseV1 {
  readonly source: WorkspaceSourceIdV1;
  readonly operation: 'search' | 'list' | 'open';
  readonly items: readonly { readonly kind: WorkspaceSourceDescriptorV1['kind']; readonly item_id: string; readonly linked: boolean; readonly released_fields_sha256: Sha256Digest }[];
}
export interface PersonWorkspaceReleaseAuditV1 {
  /** Must commit before the released bytes leave Layer 3. */
  record(release: PersonWorkspaceReleaseV1): Sha256Digest;
}

/** Content-free: the question, evidence and prose appear only as digests or release receipts. */
export class SqlitePersonAgenticAskAuditV1 {
  constructor(private readonly database: Database.Database, private readonly now: () => string = () => new Date().toISOString()) {}

  forRequest(context: AgenticAskAuditRequestContextV1): AgenticAskAuditPortV1 {
    const boundContext = this.bind(context);
    return Object.freeze({ append: (entry: AgenticAskAuditEntryV1) => this.appendBound(boundContext, entry) });
  }

  forLiveRequest<C extends PersonLiveEvidenceCitationV1>(context: AgenticAskAuditRequestContextV1): PersonLiveEvidenceAuditV1<C> {
    const bound = this.bind(context);
    // Rows are keyed by their digest, so this keeps repeat releases within one clock tick distinct.
    let releaseSequence = 0;
    return Object.freeze<PersonLiveEvidenceAuditV1<C>>({ record: async (release) => {
      const binding = release.binding;
      if (binding.organization_id !== bound.organization_id || binding.principal_id !== bound.principal_id ||
          binding.membership_id !== bound.membership_id) throw new Error('Live release audit binding is invalid');
      // Copy an explicit allowlist: adapter extras, handles and evidence bodies must never be serialized.
      const read_binding = { organization_id: binding.organization_id, principal_id: binding.principal_id, membership_id: binding.membership_id,
        tool_id: binding.tool_id, external_scope_id: binding.external_scope_id, external_subject_id: binding.external_subject_id, read_grant_sha256: binding.read_grant_sha256 };
      const recorded_at = this.now();
      const prompt_sha256 = canonicalSha256({ kind: 'echo-person-live-evidence-selection-v1', binding: read_binding, operation: release.operation });
      const answer_sha256 = canonicalSha256(release.citations);
      // Citations are kept as digests so that no presentation URL is retained.
      const citations = release.citations.map((citation, index) => ({ kind: citation.kind, released_value_sha256: release.value_digests[index], coordinates: { object_id: release.coordinates[index]!.object_id, ...(release.coordinates[index]!.container_id === undefined ? {} : { container_id: release.coordinates[index]!.container_id }) }, ...(citation.kind === 'tool_container' ? {} : { text_sha256: citation.text_sha256 }), citation_sha256: canonicalSha256(citation) }));
      return this.insert({ schema_version: 1, kind: 'echo-person-live-evidence-release-audit-v1', context_kind: 'answer_composition', ...bound,
        release_sequence: ++releaseSequence, binding: read_binding, operation: release.operation, citations, prompt_sha256, answer_sha256, recorded_at }, prompt_sha256, answer_sha256, recorded_at);
    } });
  }

  forFollowUpRequest(context: AgenticAskAuditRequestContextV1): PersonFollowUpReleaseAuditV1 {
    return Object.freeze<PersonFollowUpReleaseAuditV1>({ record: this.itemWitness(context, 'echo-person-follow-up', release =>
      ({ selected: { operation: release.operation }, items: release.items.map(item => ({ item_id: item.item_id, released_fields_sha256: item.released_fields_sha256 })) })) });
  }

  forWorkspaceRequest(context: AgenticAskAuditRequestContextV1): PersonWorkspaceReleaseAuditV1 {
    return Object.freeze<PersonWorkspaceReleaseAuditV1>({ record: this.itemWitness(context, 'echo-person-workspace', release =>
      ({ selected: { source: release.source, operation: release.operation },
        items: release.items.map(item => ({ kind: item.kind, item_id: item.item_id, linked: item.linked, released_fields_sha256: item.released_fields_sha256 })) })) });
  }

  /** `copy` is an explicit allowlist: nothing else in a release may reach the row. Empty releases are committed too. */
  private itemWitness<R>(context: AgenticAskAuditRequestContextV1, name: string, copy: (release: R) => { readonly selected: Readonly<Record<string, string>>; readonly items: readonly unknown[] }): (release: R) => Sha256Digest {
    const bound = this.bind(context);
    let releaseSequence = 0;
    return (release) => {
      const { selected, items } = copy(release);
      const recorded_at = this.now();
      const prompt_sha256 = canonicalSha256({ kind: `${name}-selection-v1`, ...selected });
      const answer_sha256 = canonicalSha256(items);
      return this.insert({ schema_version: 1, kind: `${name}-release-audit-v1`, context_kind: 'answer_composition', ...bound,
        release_sequence: ++releaseSequence, ...selected, items, prompt_sha256, answer_sha256, recorded_at }, prompt_sha256, answer_sha256, recorded_at);
    };
  }

  private insert(body: object, prompt_sha256: Sha256Digest | null, answer_sha256: Sha256Digest | null, recorded_at: string): Sha256Digest {
    return appendAuditRowV1(this.database, "authority_person_read_decision_audit_v2", body, recorded_at, { context_kind: "answer_composition", prompt_sha256, answer_sha256 });
  }

  private bind(context: AgenticAskAuditRequestContextV1): AgenticAskAuditRequestContextV1 {
    return Object.freeze({
      authority_id: context.authority_id,
      organization_id: context.organization_id,
      state_lineage_id: context.state_lineage_id,
      principal_id: context.principal_id,
      membership_id: context.membership_id,
      session_family_id: context.session_family_id,
      request_id: context.request_id,
    });
  }

  private appendBound(context: AgenticAskAuditRequestContextV1, entry: AgenticAskAuditEntryV1): Sha256Digest {
    const body = Object.freeze({
      schema_version: 1,
      kind: "echo-person-agentic-ask-audit-v1",
      context_kind: "answer_composition",
      ...context,
      ...(entry.trigger === undefined ? {} : { trigger: entry.trigger }),
      ...(entry.budget === undefined ? {} : { budget: entry.budget }),
      outcome: entry.outcome,
      receipt_digests: entry.receipt_digests,
      rounds: entry.rounds,
      model_calls: entry.model_calls,
      repairs: entry.repairs,
      fallbacks: entry.fallbacks,
      citation_count: entry.citation_count,
      checked_at: entry.checked_at,
      prompt_sha256: entry.prompt_sha256,
      answer_sha256: entry.answer_sha256,
      response_sha256: entry.response_sha256,
      generations: entry.generations,
      generation_usage: entry.generation_usage,
      finish_reason_counts: entry.finish_reason_counts,
      ...(entry.named_citation_digests === undefined ? {} : { named_citation_digests: [...entry.named_citation_digests] }),
    });
    return this.insert(body, entry.prompt_sha256, entry.answer_sha256, entry.checked_at ?? this.now());
  }
}
