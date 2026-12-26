import type { AdapterIdentity } from "./adapter.js";
import type { JsonObject } from "./json.js";

type AdapterCursor = string;

const MEETING_CONTEXT_SCHEMA_VERSION = 1 as const;

export interface MeetingTime {
  scheduled_start_at?: string;
  scheduled_end_at?: string;
  actual_start_at?: string;
  actual_end_at?: string;
  timezone?: string;
  all_day?: boolean;
}

type MeetingParticipantIdentityKind = 'source' | 'email' | 'phone' | 'other';

export interface MeetingParticipantIdentity {
  kind: MeetingParticipantIdentityKind;
  value: string;
}

type MeetingParticipantRole =
  | 'organizer'
  | 'host'
  | 'invitee'
  | 'attendee'
  | 'speaker'
  | 'note_taker'
  | 'bot';

export interface MeetingParticipant {
  id: string;
  display_name?: string;
  identities?: readonly MeetingParticipantIdentity[];
  roles?: readonly MeetingParticipantRole[];
}

type MeetingContentKind =
  | 'summary'
  | 'note'
  | 'agenda'
  | 'transcript'
  | 'caption'
  | 'chat_message'
  | 'chapter'
  | 'provider_action_item'
  | 'provider_decision'
  | 'artifact_text'
  | 'other';

export interface MeetingContentBlock {
  id: string;
  kind: MeetingContentKind;
  text: string;
  speaker_participant_id?: string;
  sequence?: number;
  started_at?: string;
  ended_at?: string;
  start_offset_ms?: number;
  end_offset_ms?: number;
  language?: string;
  confidence?: number;
  origin?: 'human' | 'source_ai' | 'imported' | 'unknown';
  source_external_id?: string;
  metadata?: Readonly<JsonObject>;
}

export interface MeetingProvenance {
  source: AdapterIdentity & { kind: 'meeting-source' };
  external_id: string;
  canonical_revision: string;
  observed_at: string;
  normalizer_version: string;
  source_revision?: string;
  source_created_at?: string;
  source_updated_at?: string;
  source_url?: string;
  metadata?: Readonly<JsonObject>;
}

/** Adapters must leave facts their source does not provide absent. */
export interface MeetingDocument {
  schema_version: typeof MEETING_CONTEXT_SCHEMA_VERSION;
  id: string;
  provenance: MeetingProvenance;
  participants: readonly MeetingParticipant[];
  content: readonly MeetingContentBlock[];
  title?: string;
  time?: MeetingTime;
}

export interface MeetingPullRequest {
  cursor?: AdapterCursor;
  limit?: number;
}

export interface MeetingBatch {
  meetings: readonly MeetingDocument[];
  next_cursor?: AdapterCursor;
}
