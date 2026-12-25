import type { AnswerSource, ItemRef } from '../shared/protocol.js';

interface Opener {
  readonly pane: 'record' | 'passages' | 'follow_up' | 'project' | 'person' | 'tool' | 'external';
  readonly page: FullPage | null;
}

type FullPage = { readonly kind: 'reader'; readonly ref: ItemRef } | { readonly kind: 'follow_up'; readonly item_id: string }
  | { readonly kind: 'project'; readonly project_id: string } | { readonly kind: 'tools' };

const reader = (ref: ItemRef): FullPage => ({ kind: 'reader', ref });
const EXTERNAL: Opener = { pane: 'external', page: null };

const OPENERS: { readonly [K in AnswerSource['kind']]: (source: Extract<AnswerSource, { kind: K }>) => Opener } = {
  record: source => ({ pane: 'record', page: reader({ kind: 'meeting', id: source.record.record_sha256 }) }),
  original: source => ({ pane: 'passages', page: source.item === undefined ? null : reader(source.item) }),
  follow_up: source => ({ pane: 'follow_up', page: { kind: 'follow_up', item_id: source.item_id } }),
  project: source => ({ pane: 'project', page: { kind: 'project', project_id: source.project_id } }),
  person: () => ({ pane: 'person', page: null }),
  tool: () => ({ pane: 'tool', page: { kind: 'tools' } }),
  ticket: () => EXTERNAL,
  page: () => EXTERNAL,
  container: () => EXTERNAL,
};

export function openerOf(source: AnswerSource): Opener {
  return (OPENERS[source.kind] as (value: AnswerSource) => Opener)(source);
}

export function sourceKey(source: AnswerSource): string {
  if (source.kind === 'record') return `record:${source.atom_id}`;
  if (source.kind === 'follow_up') return `follow_up:${source.item_id}`;
  if (source.kind === 'project') return `project:${source.project_id}`;
  if (source.kind === 'person') return `person:${source.membership_id}`;
  if (source.kind === 'tool') return `tool:${source.tool_id}`;
  if (source.kind === 'original') {
    const { ref } = source;
    return `original:${ref.source_id}:${ref.revision_id}:${ref.representation_sha256}:${ref.anchor_sha256}`;
  }
  return `${source.kind}:${source.tool_id}:${source.permalink}`;
}
