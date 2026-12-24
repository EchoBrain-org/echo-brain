import type Database from 'better-sqlite3';
import { canonicalSha256 } from '@echo-brain/federation-protocol';
import type { SourceAdapterIdentityV1 } from '@echo-brain/organization-processing/core';
import { readAdmittedMeetingProcessingCommitmentsV1, type AdmittedMeetingProcessingCommitmentsV1 } from '@echo-brain/organization-processing/admitted-meeting-processing/admitted-meeting-processing-commitments';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';

export interface MeetingIntakePersonV1 { readonly organization_id: string; readonly principal_id: string; readonly membership_id: string }
/** `mine` is the meetings the person captured. A source belongs to its person, never to a project. */
export interface PersonalMeetingWatchV1 { readonly watch: 'off' | 'mine' | 'folder'; readonly folder_id: string | null }
export interface MeetingIntakeSettingV1 extends MeetingIntakePersonV1, PersonalMeetingWatchV1 {
  readonly source_key: string; readonly person_key: string; readonly suggested_project_id: string | null; readonly settings_revision: number;
  readonly source_adapter_id: string; readonly source_adapter_version: string; readonly source_adapter_instance_id: string;
}
/** The shared intake owns only `manual`; every other field is the provider's and must survive through spreads. */
export interface PersonalMeetingCheckpointV1 { readonly manual: readonly string[] }
export interface PersonalMeetingCheckpointCodecV1 {
  read(value: string): PersonalMeetingCheckpointV1;
  write(value: PersonalMeetingCheckpointV1): string;
  initial(): string;
  /** The provider must restart its change detection from `at`, a UTC instant. */
  watch(value: PersonalMeetingCheckpointV1, watch: PersonalMeetingWatchV1, at: string): PersonalMeetingCheckpointV1;
  ready(value: PersonalMeetingCheckpointV1): boolean;
  forgetCancelled?(value: PersonalMeetingCheckpointV1, cancelled: readonly string[]): PersonalMeetingCheckpointV1;
  acquisitionStatus?(value: PersonalMeetingCheckpointV1): string | null;
}
const OFF: PersonalMeetingWatchV1 = Object.freeze({ watch: 'off', folder_id: null });
function denied(): never { throw new AuthorityOperationError('unauthorized', 'Personal meeting access is unavailable'); }

/** A chosen project is only a suggestion and grants nothing: unapproved notes stay readable by their importer alone. */
export class SqlitePersonMeetingIntakeV1 {
  constructor(private readonly db: Database.Database, private readonly cursor: PersonalMeetingCheckpointCodecV1) {}
  currentPerson(person: MeetingIntakePersonV1, project: string | null = null) {
    const membership = this.db.prepare("SELECT membership_type FROM authority_memberships WHERE organization_id=? AND principal_id=? AND membership_id=? AND status='active'").get(person.organization_id, person.principal_id, person.membership_id) as { membership_type: 'owner' | 'employee' } | undefined;
    if (!membership) denied();
    const grant = project === null ? null : this.db.prepare(`SELECT m.* FROM authority_project_memberships_v1 m JOIN authority_projects_v1 p ON p.project_id=m.project_id AND p.organization_id=m.organization_id
      WHERE m.organization_id=? AND m.principal_id=? AND m.membership_id=? AND m.project_id=? AND m.status='active' AND p.status='active'`).get(person.organization_id, person.principal_id, person.membership_id, project);
    if (project !== null && !grant) denied();
    return { membership_type: membership.membership_type, grant_sha256: canonicalSha256({ person, membership, grant }) };
  }
  list(person?: MeetingIntakePersonV1): readonly MeetingIntakeSettingV1[] {
    if (person) this.currentPerson(person);
    return this.db.prepare(`SELECT s.*,a.organization_id,a.principal_id,a.membership_id,a.source_adapter_id,a.source_adapter_version,a.source_adapter_instance_id
      FROM authority_person_meeting_sources_v2 s JOIN authority_live_source_admission_v2 a ON a.source_key=s.source_key
      ${person ? 'WHERE s.person_key=?' : ''} ORDER BY s.source_key`).all(...(person ? [canonicalSha256(person)] : [])) as MeetingIntakeSettingV1[];
  }
  requireCurrent(setting: MeetingIntakeSettingV1): void {
    this.currentPerson(setting);
    const row = this.db.prepare('SELECT settings_revision,watch,folder_id FROM authority_person_meeting_sources_v2 WHERE source_key=?').get(setting.source_key) as { settings_revision: number } & PersonalMeetingWatchV1 | undefined;
    if (!row || row.settings_revision !== setting.settings_revision || row.watch !== setting.watch || row.folder_id !== setting.folder_id) throw new AuthorityOperationError('stale_access_state', 'Meeting intake settings changed');
  }
  ensure(input: { readonly person: MeetingIntakePersonV1; readonly identity: SourceAdapterIdentityV1;
    readonly normalizer_version: string; readonly custodian: unknown; readonly processor: AdmittedMeetingProcessingCommitmentsV1['processor']; readonly current: () => void;
    readonly custodian_assurance?: string }): MeetingIntakeSettingV1 {
    return this.db.transaction(() => {
      input.current();
      const { person, identity, processor } = input;
      const member = this.currentPerson(person);
      const source_key = `pms_${canonicalSha256({ person, identity }).slice(7)}`;
      const old = this.list(person).find(row => row.source_key === source_key);
      if (old) {
        if (canonicalSha256(readAdmittedMeetingProcessingCommitmentsV1(this.db, old.source_key).processor) !== canonicalSha256(processor)) {
          throw new AuthorityOperationError('unavailable', 'The meeting processor changed. Reset staging before importing with the selected processor.');
        }
        return old;
      }
      const now = new Date().toISOString();
      const initial = this.cursor.initial();
      const semantic = canonicalSha256({ source_key, person, identity, processor, custodian: input.custodian, normalizer_version: input.normalizer_version });
      this.db.prepare(`INSERT INTO authority_live_source_admission_v2(source_key,organization_id,principal_id,membership_id,membership_type,
        source_adapter_id,source_adapter_version,source_adapter_instance_id,normalizer_version,source_custodian_sha256,source_custodian_assurance,source_custodian_observed_at,
        source_credential_reference_sha256,initial_cursor,cutoff_at,processor_adapter_id,processor_adapter_version,processor_instance_id,processor_configuration_sha256,processor_credential_reference_sha256,semantic_input_sha256,admitted_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(source_key, person.organization_id, person.principal_id, person.membership_id, member.membership_type,
        identity.adapter_id, identity.version, identity.instance_id, input.normalizer_version, canonicalSha256(input.custodian), input.custodian_assurance ?? 'personal_oauth_email_workspace', now,
        canonicalSha256({ person, tool: identity.adapter_id }), initial, now, processor.adapter_id, processor.version, processor.instance_id, processor.configuration_sha256, processor.credential_reference_sha256, semantic, now);
      this.db.prepare('INSERT INTO authority_live_source_progress_v2 VALUES(?,?,?,0,?)').run(source_key, semantic, initial, now);
      this.db.prepare("INSERT INTO authority_person_meeting_sources_v2(source_key,person_key,watch,folder_id,suggested_project_id,settings_revision) VALUES(?,?,'off',NULL,NULL,0)").run(source_key, canonicalSha256(person));
      input.current(); return this.list(person).find(row => row.source_key === source_key)!;
    }).immediate();
  }
  checkpoint(sourceKey: string): PersonalMeetingCheckpointV1 {
    const row = this.db.prepare('SELECT cursor FROM authority_live_source_progress_v2 WHERE source_key=?').get(sourceKey) as { cursor: string } | undefined;
    if (!row) denied(); return this.cursor.read(row.cursor);
  }
  private write(sourceKey: string, checkpoint: PersonalMeetingCheckpointV1): void {
    const next = this.cursor.write(checkpoint);
    this.db.prepare('UPDATE authority_live_source_progress_v2 SET cursor=?,cursor_version=cursor_version+1,updated_at=? WHERE source_key=? AND cursor!=?').run(next, new Date().toISOString(), sourceKey, next);
  }
  suggestions(sourceKey: string, externalId: string): readonly string[] {
    return this.db.prepare('SELECT project_id FROM authority_person_meeting_suggestions_v1 WHERE source_key=? AND external_id=? ORDER BY project_id')
      .pluck().all(sourceKey, externalId) as string[];
  }
  /**
   * The proposal freezes this set before the cursor advance records the pending choices, so the active-member rule here
   * must match the one in `promoteConsumedImports`. It decodes no cursor, so it serves any provider's intake.
   */
  proposalSuggestions(sourceKey: string, externalId: string): readonly string[] {
    return this.db.prepare(`SELECT project_id FROM authority_person_meeting_suggestions_v1 WHERE source_key=? AND external_id=?
      UNION
      SELECT pending.project_id FROM authority_person_meeting_pending_suggestions_v1 AS pending
        JOIN authority_live_source_admission_v2 AS admission ON admission.source_key=pending.source_key
        JOIN authority_project_memberships_v1 AS grant_row ON grant_row.project_id=pending.project_id
         AND grant_row.organization_id=admission.organization_id AND grant_row.principal_id=admission.principal_id
         AND grant_row.membership_id=admission.membership_id AND grant_row.status='active'
        JOIN authority_projects_v1 AS project ON project.project_id=grant_row.project_id
         AND project.organization_id=grant_row.organization_id AND project.status='active'
       WHERE pending.source_key=? AND pending.external_id=?
      ORDER BY project_id`).pluck().all(sourceKey, externalId, sourceKey, externalId) as string[];
  }
  /** Saving the same watch changes only the suggestion: writing the checkpoint would restart its change detection. */
  watch(setting: MeetingIntakeSettingV1, watch: PersonalMeetingWatchV1, suggestedProjectId: string | null, current: () => void): void {
    if ((watch.watch === 'folder') !== (watch.folder_id !== null) || (watch.watch === 'off' && suggestedProjectId !== null)) throw new AuthorityOperationError('invalid_request', 'Invalid meeting watch');
    this.db.transaction(() => {
      current();
      if (watch.watch === 'off') this.currentPerson(setting); else { this.requireCurrent(setting); this.currentPerson(setting, suggestedProjectId); }
      // requireCurrent pinned the revision, so `setting` holds the stored watch and suggestion.
      if (watch.watch !== 'off' && watch.watch === setting.watch && watch.folder_id === setting.folder_id) {
        // The revision bump fences a pass in flight, so it records no delivery under the former suggestion.
        if (suggestedProjectId !== setting.suggested_project_id) this.db.prepare('UPDATE authority_person_meeting_sources_v2 SET suggested_project_id=?,settings_revision=settings_revision+1 WHERE source_key=?')
          .run(suggestedProjectId, setting.source_key);
        current();
        return;
      }
      const at = new Date().toISOString();
      for (const old of this.list({ organization_id: setting.organization_id, principal_id: setting.principal_id, membership_id: setting.membership_id })) {
        if (old.watch === 'off' && old.source_key !== setting.source_key) continue;
        const selected = old.source_key === setting.source_key ? { watch: watch.watch, folder_id: watch.folder_id } : OFF;
        this.db.prepare("UPDATE authority_person_meeting_sources_v2 SET watch='off',folder_id=NULL,suggested_project_id=NULL,settings_revision=settings_revision+1 WHERE source_key=?").run(old.source_key);
        this.write(old.source_key, this.cursor.watch(this.checkpoint(old.source_key), selected, at));
      }
      // Set the watch only after the loop cleared the former one: a unique index allows one watch per person.
      if (watch.watch !== 'off') this.db.prepare('UPDATE authority_person_meeting_sources_v2 SET watch=?,folder_id=?,suggested_project_id=?,settings_revision=settings_revision+1 WHERE source_key=?')
        .run(watch.watch, watch.folder_id, suggestedProjectId, setting.source_key);
      current();
    }).immediate();
  }
  cancelImport(setting: MeetingIntakeSettingV1, meetingId: string, current: () => void): void {
    this.db.transaction(() => {
      current(); this.currentPerson(setting);
      const checkpoint = this.checkpoint(setting.source_key);
      const kept = this.cursor.forgetCancelled?.(checkpoint, [meetingId]) ?? checkpoint;
      this.write(setting.source_key, { ...kept, manual: checkpoint.manual.filter(id => id !== meetingId) });
      this.db.prepare('DELETE FROM authority_person_meeting_pending_suggestions_v1 WHERE source_key=? AND external_id=?').run(setting.source_key, meetingId);
      this.db.prepare('DELETE FROM authority_live_source_held_extractions_v1 WHERE source_key=? AND external_id=?').run(setting.source_key, meetingId);
      current();
    }).immediate();
  }
  enqueue(setting: MeetingIntakeSettingV1, meetingId: string, projectId: string | null, current: () => void): void {
    this.db.transaction(() => {
      current(); this.requireCurrent(setting);
      const old = this.checkpoint(setting.source_key);
      // Pending choices left by an import the queue dropped are stale.
      if (!old.manual.includes(meetingId)) this.db.prepare('DELETE FROM authority_person_meeting_pending_suggestions_v1 WHERE source_key=? AND external_id=?').run(setting.source_key, meetingId);
      if (projectId !== null) {
        this.currentPerson(setting, projectId);
        this.db.prepare(`INSERT INTO authority_person_meeting_pending_suggestions_v1(source_key,external_id,project_id,created_at) VALUES (?,?,?,?)
          ON CONFLICT(source_key,external_id,project_id) DO NOTHING`).run(setting.source_key, meetingId, projectId, new Date().toISOString());
      }
      this.write(setting.source_key, { ...old, manual: [...new Set([...old.manual, meetingId])] });
      current();
    }).immediate();
  }
  /**
   * Call inside the transaction that admits the meeting. A queued import's projects wait for `promoteConsumedImports`.
   * A suggestion must never stop intake.
   */
  recordAdmission(setting: MeetingIntakeSettingV1, externalId: string): void {
    this.requireCurrent(setting);
    const project = setting.suggested_project_id;
    if (project === null || this.checkpoint(setting.source_key).manual.includes(externalId) || !this.isMember(setting, project)) return;
    this.suggest(setting, externalId, project);
  }
  /**
   * Call inside the cursor-advance transaction, after its compare-and-set succeeded: a cancelled import changes the
   * cursor first, so its projects are never recorded.
   */
  promoteConsumedImports(setting: MeetingIntakeSettingV1, expectedCursor: string, nextCursor: string): void {
    const next = new Set(this.cursor.read(nextCursor).manual);
    for (const externalId of this.cursor.read(expectedCursor).manual.filter(id => !next.has(id))) {
      const pending = this.db.prepare('SELECT project_id FROM authority_person_meeting_pending_suggestions_v1 WHERE source_key=? AND external_id=? ORDER BY project_id')
        .pluck().all(setting.source_key, externalId) as string[];
      for (const projectId of pending) {
        if (this.isMember(setting, projectId)) this.suggest(setting, externalId, projectId);
      }
      this.db.prepare('DELETE FROM authority_person_meeting_pending_suggestions_v1 WHERE source_key=? AND external_id=?').run(setting.source_key, externalId);
    }
  }
  /** Undefined refuses the advance: the consumed import was cancelled, or something other than the queue changed. */
  rebase(transition: { readonly expected_cursor: string; readonly next_cursor: string; readonly current_cursor: string }): string | undefined {
    const pulled = this.cursor.read(transition.expected_cursor), next = this.cursor.read(transition.next_cursor), now = this.cursor.read(transition.current_cursor);
    const consumed = pulled.manual.filter(id => !next.manual.includes(id));
    const cancelled = pulled.manual.filter(id => !now.manual.includes(id));
    const clean = (value: PersonalMeetingCheckpointV1) => this.cursor.forgetCancelled?.(value, cancelled) ?? value;
    if (this.cursor.write({ ...clean(pulled), manual: [] }) !== this.cursor.write({ ...now, manual: [] }) || consumed.some(id => !now.manual.includes(id))) return undefined;
    return this.cursor.write({ ...clean(next), manual: now.manual.filter(id => !consumed.includes(id)) });
  }
  private isMember(person: MeetingIntakePersonV1, projectId: string): boolean {
    try { this.currentPerson(person, projectId); return true; }
    catch (error) { if (error instanceof AuthorityOperationError && error.code === 'unauthorized') return false; throw error; }
  }
  private suggest(setting: MeetingIntakeSettingV1, externalId: string, projectId: string): void {
    this.db.prepare(`INSERT INTO authority_person_meeting_suggestions_v1(source_key,external_id,project_id,created_at) VALUES (?,?,?,?)
      ON CONFLICT(source_key,external_id,project_id) DO NOTHING`).run(setting.source_key, externalId, projectId, new Date().toISOString());
  }
}
