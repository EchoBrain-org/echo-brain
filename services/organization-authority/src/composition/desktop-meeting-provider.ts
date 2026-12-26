import { createDesktopMeetingNotes } from './desktop-meeting-notes.js';
import type { PersonHttpRuntimeResourcesV1 } from './organization-authority-api-runtime.js';
import { join } from 'node:path';
import { CAPTURED_MEETING_ID, validateCapturedMeeting } from '@echo-brain/organization-api';
import { canonicalSha256 } from '@echo-brain/federation-protocol';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import type { MeetingDocument } from '@echo-brain/organization-processing/core';
import { bindPersonProviderStateV1, openPersonProviderDatabaseV1 } from './person-provider-state-v1.js';
import { meetingIntakePersonV1, type PersonMeetingProviderV1 } from './person-meeting-runtime-v1.js';

const adapter = 'desktop-capture';
const version = '1.0.0';
const normalizer = 'desktop-transcript-v1';

function readCursor(cursor: string): { manual: string[] } {
  const ids: unknown = JSON.parse(cursor);
  if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string' && CAPTURED_MEETING_ID.test(id)) || new Set(ids).size !== ids.length)
    throw new AuthorityOperationError('invalid_request', 'Invalid desktop meeting queue');
  return { manual: ids };
}

export function openDesktopMeetingProvider(directory: string, coordinates: { authority_id: string; organization_id: string; state_lineage_id: string }, resources: Pick<PersonHttpRuntimeResourcesV1, 'database' | 'meeting_generation'> & { readonly stagingReplay?: boolean }) {
  const { database: db, close } = openPersonProviderDatabaseV1(join(directory, 'desktop-meetings.sqlite'), {
    bind(database) {
      const { authority_id, organization_id, state_lineage_id } = coordinates;
      bindPersonProviderStateV1(database, 'authority_desktop_binding_v1', { authority_id, organization_id, state_lineage_id }, 'Desktop meetings belong to a different Authority');
      database.exec('CREATE TABLE IF NOT EXISTS captures (person TEXT NOT NULL, id TEXT NOT NULL, meeting TEXT NOT NULL, PRIMARY KEY(person,id)) STRICT');
    },
  });
  function unavailable(): never { throw new AuthorityOperationError('not_found', 'Desktop meeting operation unavailable'); }
  const notes = createDesktopMeetingNotes(db, resources.database, resources.meeting_generation, resources.stagingReplay === true);
  const provider: PersonMeetingProviderV1 = {
    capture: notes.capture,
    id: 'desktop', listed: false, member_submission: true, custodian_assurance: 'authenticated_person_submission', normalizer_version: normalizer,
    connection_http: { routes: [], async accept() { return unavailable(); } },
    tool: () => ({ tool_id: 'desktop', display_name: 'ECHO meeting capture', availability: 'enabled', personal_status: 'linked',
      external_scope_id: null, external_subject_id: null, organization_setup: null }),
    cursor: { initial: () => '[]', read: readCursor, write: ({ manual }) => JSON.stringify(manual), watch: () => unavailable(), ready: () => false,
      policy: { source_adapter_id: adapter, assert_live_cursor: readCursor } },
    async open(person, current) {
      current();
      const instance_id = 'desktop-' + canonicalSha256(meetingIntakePersonV1(person)).slice(7);
      return {
        identity: { kind: 'meeting-source', adapter_id: adapter, instance_id, version },
        custodian: meetingIntakePersonV1(person), current, workspace: null, email: null,
        async folders() { return []; }, async browse() { return unavailable(); }, async preview() { return unavailable(); },
      };
    },
    source(setting, current) {
      const identity = { kind: 'meeting-source' as const, adapter_id: adapter, instance_id: setting.source_adapter_instance_id, version };
      return { identity, requireCurrent: current, async pull(request) {
        current();
        const { manual } = readCursor(request.cursor ?? '[]');
        const id = manual[0];
        if (!id) return { meetings: [] };
        const bytes = db.prepare('SELECT meeting FROM captures WHERE person=? AND id=?').pluck().get(identity.instance_id, id);
        if (typeof bytes !== 'string') return unavailable();
        const input = validateCapturedMeeting(JSON.parse(bytes));
        const meeting: MeetingDocument = {
          schema_version: 1, id, title: input.title, lifecycle: 'completed', participants: [], artifacts: [],
          provenance: { source: identity, external_id: id, canonical_revision: canonicalSha256(input), normalizer_version: normalizer, observed_at: input.ended_at },
          time: { actual_start_at: input.started_at, actual_end_at: input.ended_at },
          capture: { state: 'complete', components: [{ kind: 'transcript', state: 'available' }] },
          content: input.turns.map((turn, index) => ({ id: 'turn-' + index, kind: 'transcript', sequence: index,
            start_offset_ms: turn.offset_ms, text: turn.speaker + ': ' + turn.text })),
        };
        return { meetings: [meeting], next_cursor: JSON.stringify(manual.slice(1)) };
      } };
    },
  };
  return { provider, close, meetingOrigin: notes.meetingOrigin, fileTasks: notes.fileTasks, meetingTitle: notes.meetingTitle };
}
