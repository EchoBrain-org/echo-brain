import { describe, expect, it } from 'vitest';
import {
  assertCanonicalMeetingDocument,
  type MeetingDocument,
} from "../../src/core/index.js";

const source = {
  kind: 'meeting-source' as const,
  adapter_id: 'fixture-source',
  instance_id: 'primary',
  version: '2.0.0',
};

const minimalMeeting: MeetingDocument = {
  schema_version: 1,
  id: 'fixture-source:primary:meeting-1',
  provenance: {
    source,
    external_id: 'meeting-1',
    canonical_revision: 'sha256:fixture-revision',
    observed_at: '2026-07-16T20:00:00.000Z',
    normalizer_version: '2.0.0',
  },
  participants: [],
  content: [],
};

describe('canonical meeting document validator', () => {
  it('accepts a minimal document with optional source context absent', () => {
    expect(() => assertCanonicalMeetingDocument(minimalMeeting, source)).not.toThrow();
  });

  it('accepts heterogeneous tool-agnostic context and validates its references', () => {
    const richMeeting: MeetingDocument = {
      ...minimalMeeting,
      title: 'Architecture review',
      time: {
        scheduled_start_at: '2026-07-16T18:00:00.000Z',
        scheduled_end_at: '2026-07-16T19:00:00.000Z',
        timezone: 'America/Los_Angeles',
      },
      participants: [
        {
          id: 'participant-1',
          display_name: 'Operator',
          identities: [{ kind: 'email', value: 'operator@example.test' }],
          roles: ['organizer', 'speaker'],
        },
      ],
      content: [
        {
          id: 'agenda-1',
          kind: 'agenda',
          text: 'Confirm the normalized boundary.',
          origin: 'human',
        },
        {
          id: 'chat-1',
          kind: 'chat_message',
          text: 'Decision: use a stable envelope.',
          speaker_participant_id: 'participant-1',
          sequence: 0,
        },
      ],
    };

    expect(() => assertCanonicalMeetingDocument(richMeeting, source)).not.toThrow();
  });

  it('rejects dangling participant references at runtime', () => {
    const invalid = {
      ...minimalMeeting,
      content: [
        {
          id: 'block-1',
          kind: 'other',
          text: 'Unresolved references are not evidence-safe.',
          speaker_participant_id: 'missing-participant',
        },
      ],
    };

    expect(() => assertCanonicalMeetingDocument(invalid, source)).toThrow(/does not resolve/);
  });

  it.each([
    ['an empty id', { id: '' }, 'id must be a non-empty string'],
    ['a blank name', { id: 'ada', display_name: ' ' }, 'display_name must be a non-empty string'],
    ['an unknown identity kind', { id: 'ada', identities: [{ kind: 'handle', value: 'ada' }] }, 'identities[0].kind is invalid'],
    ['the same identity twice', { id: 'ada', identities: [{ kind: 'email', value: 'ada@example.test' }, { kind: 'email', value: 'ada@example.test' }] }, 'identities must be unique'],
    ['an unknown role', { id: 'ada', roles: ['owner'] }, 'roles[0] is invalid'],
    ['the same role twice', { id: 'ada', roles: ['bot', 'bot'] }, 'roles must be unique'],
  ])('refuses a participant with %s', (_name, participant, reason) => {
    expect(() => assertCanonicalMeetingDocument({ ...minimalMeeting, participants: [participant] }, source)).toThrow(`meeting.participants[0].${reason}`);
  });

  it('refuses two participants with one id', () => {
    expect(() => assertCanonicalMeetingDocument({ ...minimalMeeting, participants: [{ id: 'ada' }, { id: 'ada' }] }, source))
      .toThrow('meeting participant ids must be unique');
  });

  it.each([
    ['another schema version', { schema_version: 2 }, 'meeting.schema_version must be 1'],
    ['an empty id', { id: '' }, 'meeting.id must be a non-empty string'],
    ['a blank title', { title: ' ' }, 'meeting.title must be a non-empty string'],
    ['a time that is not UTC', { time: { actual_start_at: '2026-07-16T18:00:00.000+02:00' } }, 'meeting.time.actual_start_at must be a canonical UTC timestamp'],
  ])('refuses a meeting with %s', (_name, change, reason) => {
    expect(() => assertCanonicalMeetingDocument({ ...minimalMeeting, ...change }, source)).toThrow(reason);
  });

  it('refuses every field that is not part of the meeting, at each level', () => {
    const block = { id: 'block-1', kind: 'note', text: 'A note.' };
    for (const [field, invalid] of [
      ['meeting.capture', { ...minimalMeeting, capture: { state: 'complete', components: [] } }],
      ['meeting.artifacts', { ...minimalMeeting, artifacts: [] }],
      ['meeting.context', { ...minimalMeeting, context: { owner_participant_id: 'ada' } }],
      ['meeting.participants[0].attendance', { ...minimalMeeting, participants: [{ id: 'ada', attendance: 'attended' }] }],
      ['meeting.content[0].artifact_id', { ...minimalMeeting, content: [{ ...block, artifact_id: 'artifact-1' }] }],
      ['meeting.provenance.previous_revision', { ...minimalMeeting, provenance: { ...minimalMeeting.provenance, previous_revision: 'r0' } }],
    ] as const) expect(() => assertCanonicalMeetingDocument(invalid, source)).toThrow(`${field} is not part of the canonical shape`);
  });
});
