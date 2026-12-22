import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { appendAuditRowV1 } from './audit-row-v1.js';
import { AUTHORITY_BASELINE_SCHEMA_VERSION, isCurrentAuthorityState } from '@echo-brain/organization-authority-kernel/adapters/persistence/sqlite/baseline';
import { canonicalJson, canonicalSha256, sha256Digest } from '@echo-brain/federation-protocol';
import { REVIEW_DOCUMENT_BYTES_V1, REVIEW_TARGET_PAGE_SIZE_V1, type ReviewTargetV1, type DocumentReviewResultV1,
  assertPersonDocumentOriginalV1, PERSON_DOCUMENT_EXTRACTED_TEXT_MAX_BYTES, PERSON_DOCUMENT_TEXT_CHUNK_MAX_BYTES, validatePersonDocumentUploadMetadataV2, validatePersonDocumentIdV1, type PersonDocumentSavedV2, type PersonDocumentUploadResultV2, type PersonDocumentAssociateV1, type PersonDocumentDissociateV1, type PersonDocumentAssociationReceiptV1, type PersonDocumentUploadMetadataV2, type PersonDocumentReceiptV2, type PersonDocumentMetadataV2, type PersonDocumentMediaTypeV1, type PersonDocumentExtractionStateV1, type PersonDocumentSearchV2, type PersonDocumentSearchResultV2, type PersonDocumentStatusV2, type ProjectIdV1 } from '@echo-brain/organization-api';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import type { AuthorityPersonMembershipBinding } from '@echo-brain/organization-authority-kernel/application/ports/authority-repository';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import type { PersonDocumentRepositoryV1, DocumentReadRequestV1, DocumentExtractionClaimV1, DocumentExtractionResultV1, PersonDocumentOriginalV2 } from '../../../application/ports/document-v1.js';

import { assertPersonDocumentCapacityV1 } from './document-quota-v1.js';
import { assertPersonRequestNamespaceV1 } from './person-request-namespace-v1.js';
import { SqliteSourceAdmissionStoreV1 } from './source-admission-v1.js';
import { assertPersonSourceAdmissionV1 } from './person-source-admission-v1.js';
import { personDocumentSourceEnvelopeV1 } from '../../../application/person-document-source-v1.js';
import { SqlitePersonDocumentAssociationRepositoryV1 } from './document-associations-v1.js';
import { isUploaderV1, releasedUploadAudienceV3 } from './person-upload-release-v1.js';
import { storedProjectIdsV1, storedUploadAudienceV3, storedUploadCustodyRefV1 } from './person-upload-custody-v1.js';
export { PERSON_DOCUMENT_MEMBER_QUOTA_BYTES, PERSON_DOCUMENT_ORGANIZATION_QUOTA_BYTES } from './document-quota-v1.js';
const DOCUMENT_COLUMNS = 'd.*, w.extraction_state,w.extraction_detail,w.extractor,w.extracted_text_bytes';
const SELECT = `SELECT ${DOCUMENT_COLUMNS} FROM authority_person_documents_v1 d JOIN authority_person_document_work_v1 w USING(document_id)`;
const CURRENT_SELECT = `SELECT ${DOCUMENT_COLUMNS} FROM authority_current_person_documents_v1 d JOIN authority_person_document_work_v1 w USING(document_id)`;
const REVIEW_OWNER = `d.organization_id=? AND d.principal_id=? AND d.membership_id=? AND d.membership_type=?
  AND d.audience_kind='only_me' AND d.detected_media_type='text/markdown' AND d.original_size<=?`;
const UNFILED = `NOT EXISTS (SELECT 1 FROM authority_person_document_associations_v1 a WHERE a.document_id=d.document_id)`;
type Row = AuthorityPersonMembershipBinding & { document_id: `doc_${string}`; request_id: string; request_version: 1|2; filename: string; title: string; detected_media_type: PersonDocumentMediaTypeV1; original_size: number; original_sha256: `sha256:${string}`; payload_sha256: string; audience_kind: 'only_me'|'team'|'project'|'projects'; audience_project_id: ProjectIdV1|null; submitted_association_project_ids_json: string; audience_project_ids_json: string; project_id: ProjectIdV1|null; received_at: string; extraction_state: PersonDocumentExtractionStateV1; extraction_detail: string|null; extractor: string|null; extracted_text_bytes: number };
type ReviewRow = Row & { root_document_id: string; version: number; is_current: 0 | 1; unfiled: 0 | 1 };
type Grant = { project_id: string; project_membership_id: string; role: string };
type Permissions = { actor: AuthorityPersonMembershipBinding; grants: readonly Grant[]; digest: string };
function fail(code: 'not_found'|'unauthorized'|'conflict'|'stale_access_state'|'rate_limited'|'invalid_request'|'invalid_output' = 'not_found'): never { throw new AuthorityOperationError(code, 'Document request failed'); }
function actorIdentity(actor: PersonAccessAuthorization): string { const { checked_at: _checked, ...rest } = actor; return canonicalJson(rest); }
function immutable<T>(value: T): T { const copy = JSON.parse(canonicalJson(value)) as T; const freeze = (v: unknown): void => { if (v && typeof v === 'object') { Object.values(v).forEach(freeze); Object.freeze(v); } }; freeze(copy); return copy; }
function cursorEncode(value: unknown): string { return Buffer.from(canonicalJson(value)).toString('base64url'); }
function searchCursorDecode(cursor: string|null, scope: string): {received_at:string;document_id:string}|null {
  if(cursor===null)return null;
  try {
    const value=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8')) as {scope:unknown;received_at:unknown;document_id:unknown};
    if(Object.keys(value).sort().join()!=='document_id,received_at,scope'||value.scope!==scope||typeof value.received_at!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.received_at)||!Number.isFinite(Date.parse(value.received_at))||cursorEncode(value)!==cursor)fail('invalid_request');
    return {received_at:value.received_at,document_id:validatePersonDocumentIdV1(value.document_id)};
  }catch{return fail('invalid_request');}
}
function claimFromRow(row:Row,bytes:Uint8Array,lease_token:string,authorization_sha256:string):DocumentExtractionClaimV1 {
  return {document_id:row.document_id,lease_token,bytes,filename:row.filename,source_sha256:row.original_sha256,authorization_sha256,received_at:row.received_at,contributor:{principal_id:row.principal_id,membership_id:row.membership_id},media_type:row.detected_media_type,source_scope:{organization_id:row.organization_id,custody_ref:storedUploadCustodyRefV1(row),access_policy_ref:`document-audience:${row.document_id}`,analysis_policy:'on_request'}};
}
function savedV2(row: Pick<Row,'request_id'|'document_id'|'received_at'>): PersonDocumentSavedV2 { return {schema_version:2,kind:'echo-person-document-saved-v2',request_id:row.request_id,document_id:row.document_id,received_at:row.received_at,state:'saved'}; }
/** ADR-0023: only the uploader sees the request ID, and the audience names only the reader's projects. */
function metadataV2(row: Row, association_project_ids: readonly ProjectIdV1[], permission: Permissions): PersonDocumentMetadataV2 {
  const audience = releasedUploadAudienceV3(storedUploadAudienceV3(row), new Set(permission.grants.map((grant) => grant.project_id)));
  return { schema_version: 2, kind: 'echo-person-document-metadata-v2', request_id: isUploaderV1(row, permission.actor) ? row.request_id : null, filename: row.filename, title: row.title, content_length: row.original_size, sha256: row.original_sha256, audience, association_project_ids, document_id: row.document_id, detected_media_type: row.detected_media_type, received_at: row.received_at, state: 'saved', extraction_state: row.extraction_state, extraction_detail: row.extraction_detail, extractor: row.extractor, extracted_text_bytes: row.extracted_text_bytes };
}

/** Dedicated document transactions never load originals while listing or matching text. */
export class SqlitePersonDocumentRepositoryV1 implements PersonDocumentRepositoryV1 {
  readonly sourceAdmission: SqliteSourceAdmissionStoreV1;
  constructor(private readonly database: Database.Database, private readonly now: () => string = () => new Date().toISOString()) {
    if (!isCurrentAuthorityState(database)) throw new Error(`Documents require Authority V${AUTHORITY_BASELINE_SCHEMA_VERSION} and foreign keys`);
    // SQLite lower() only folds ASCII. Keep title filtering inside the paged,
    // authorized query while applying the same Unicode rules as request input.
    database.function('echo_document_title_contains_v1', { deterministic: true }, (title, query) =>
      typeof title === 'string' && typeof query === 'string' &&
      title.normalize('NFC').toLowerCase().includes(query.normalize('NFC').toLowerCase()) ? 1 : 0);
    this.sourceAdmission=new SqliteSourceAdmissionStoreV1(database,(source,scope)=>assertPersonSourceAdmissionV1(database,source,scope));
  }
  private transaction<T>(operation: () => T): T {
    if (this.database.inTransaction) throw new Error('Document transaction is not reentrant');
    this.database.exec('BEGIN IMMEDIATE');
    try { const result = operation(); if (result && typeof (result as {then?:unknown}).then === 'function') throw new Error('Document transactions must be synchronous'); this.database.exec('COMMIT'); return result; }
    catch (error) { try { this.database.exec('ROLLBACK'); } catch {} throw error; }
  }
  private permissions(actor: AuthorityPersonMembershipBinding): Permissions {
    const active = this.database.prepare(`SELECT membership_id FROM authority_memberships WHERE organization_id=? AND principal_id=? AND membership_id=? AND membership_type=? AND status='active'`).get(actor.organization_id, actor.principal_id, actor.membership_id, actor.membership_type);
    if (!active) fail('unauthorized');
    const grants = this.database.prepare(`SELECT project_id,project_membership_id,role FROM authority_project_memberships_v1 WHERE organization_id=? AND principal_id=? AND membership_id=? AND membership_type=? AND status='active' ORDER BY project_id,project_membership_id`).all(actor.organization_id, actor.principal_id, actor.membership_id, actor.membership_type) as Grant[];
    const binding = { organization_id: actor.organization_id, principal_id: actor.principal_id, membership_id: actor.membership_id, membership_type: actor.membership_type };
    return { actor: binding, grants, digest: canonicalSha256({ actor: binding, grants }) };
  }
  private requireProject(permission: Permissions, project: string|null): void { if (project !== null && !permission.grants.some(g => g.project_id === project)) fail(); }
  /** Archived projects retain their grants and read access, but reject new uploads. */
  private requireActiveProject(organizationId: string, project: string|null): void {
    if (project !== null && !this.database.prepare(`SELECT 1 FROM authority_projects_v1 WHERE organization_id=? AND project_id=? AND status='active'`).get(organizationId, project)) fail();
  }
  private requireActiveCoordinates(permission: Permissions, projects: readonly string[]): void {
    projects.forEach((project) => this.requireActiveProject(permission.actor.organization_id, project));
  }
  private current(actor: PersonAccessAuthorization, permission: Permissions, reauthenticate: () => PersonAccessAuthorization): void {
    const current = reauthenticate(); if (actorIdentity(current) !== actorIdentity(actor) || this.permissions(current).digest !== permission.digest) fail('stale_access_state');
  }
  private auditRead<T>(actor: PersonAccessAuthorization, permission: Permissions, authorizationRevision: number, reauthenticate: () => PersonAccessAuthorization, operation: DocumentReadRequestV1['operation'], response: T): T {
    const value = response as { readonly bytes?: Uint8Array; readonly metadata?: { readonly sha256: string }; readonly documents?: readonly unknown[] };
    const auditResponse = value.bytes === undefined ? response : { metadata: value.metadata, original_sha256: value.metadata?.sha256, original_bytes: value.bytes.byteLength };
    if (Buffer.byteLength(canonicalJson(auditResponse)) > 32 * 1024) fail('invalid_output');
    this.current(actor, permission, reauthenticate); if (this.authorizationRevision(actor.organization_id) !== authorizationRevision) fail('stale_access_state');
    const audit = {schema_version:1,kind:'echo-document-read-audit-v1',audit_id:randomUUID(),organization_id:actor.organization_id,principal_id:actor.principal_id,membership_id:actor.membership_id,session_family_id:actor.session_family_id,operation,authorization_sha256:canonicalSha256({person:JSON.parse(actorIdentity(actor)),permission:permission.digest}),response_sha256:canonicalSha256(auditResponse),released_count:value.documents?.length ?? 1,checked_at:actor.checked_at};
    appendAuditRowV1(this.database,'authority_person_document_read_audit_v1',audit,actor.checked_at);
    return response;
  }
  private coordinatesV2(permission: Permissions, value: PersonDocumentUploadMetadataV2): void {
    for (const project_id of value.association_project_ids) this.requireProject(permission, project_id);
    if (value.audience.kind === 'projects') for (const project_id of value.audience.project_ids) this.requireProject(permission, project_id);
    if (value.audience.kind === 'project') this.requireProject(permission, value.audience.project_id);
  }
  private coordinateProjectsV2(value: PersonDocumentUploadMetadataV2): readonly string[] {
    const audience = value.audience.kind === 'projects' ? value.audience.project_ids : value.audience.kind === 'project' ? [value.audience.project_id] : [];
    return [...value.association_project_ids, ...audience];
  }
  preflightV2(actor: PersonAccessAuthorization, value?: PersonDocumentUploadMetadataV2): void {
    const permission = this.permissions(actor); if (!value) return;
    const input = validatePersonDocumentUploadMetadataV2(value); assertPersonRequestNamespaceV1(this.database, actor, input.request_id, 'document');
    if (this.priorReceiptV2(actor, input) === undefined) {
      this.coordinatesV2(permission, input);
      this.requireActiveCoordinates(permission, this.coordinateProjectsV2(input));
    }
  }
  private priorReceiptV2(actor: AuthorityPersonMembershipBinding, value: PersonDocumentUploadMetadataV2): PersonDocumentReceiptV2 | undefined {
    const prior=this.database.prepare(`SELECT payload_sha256,receipt_json,receipt_sha256 FROM authority_person_document_receipts_v1 WHERE organization_id=? AND membership_id=? AND request_id=?`).get(actor.organization_id,actor.membership_id,value.request_id) as {payload_sha256:string;receipt_json:string;receipt_sha256:string}|undefined;
    if (!prior) return undefined; const receipt = JSON.parse(prior.receipt_json) as PersonDocumentReceiptV2;
    if (prior.payload_sha256 !== canonicalSha256(value) || canonicalSha256(receipt) !== prior.receipt_sha256) fail('conflict'); return receipt;
  }
  private receiptVisibleV2(permission: Permissions, value: Pick<PersonDocumentUploadMetadataV2, 'association_project_ids' | 'audience'>): boolean {
    const audienceIds = value.audience.kind === 'projects' ? value.audience.project_ids : value.audience.kind === 'project' ? [value.audience.project_id] : [];
    return [...value.association_project_ids, ...audienceIds].every((project_id) => permission.grants.some((grant) => grant.project_id === project_id));
  }
  uploadV2(actor: PersonAccessAuthorization, input: PersonDocumentUploadMetadataV2, bytes: Uint8Array, reauthenticate: () => PersonAccessAuthorization): PersonDocumentUploadResultV2 {
    let value: PersonDocumentUploadMetadataV2; let media: PersonDocumentMediaTypeV1;
    try { value=validatePersonDocumentUploadMetadataV2(input); media=assertPersonDocumentOriginalV1(value,bytes); } catch { return fail('invalid_request'); }
    return this.transaction(() => {
      const permission = this.permissions(actor);
      assertPersonRequestNamespaceV1(this.database, actor, value.request_id, 'document');
      const prior = this.priorReceiptV2(actor, value);
      const receipt = prior ?? this.admitUploadV2(permission, value, media, bytes);
      this.current(actor, permission, reauthenticate);
      return immutable(prior && !this.receiptVisibleV2(permission, value) ? savedV2(prior) : receipt);
    });
  }
  private admitUploadV2(permission: Permissions, value: PersonDocumentUploadMetadataV2, media: PersonDocumentMediaTypeV1, bytes: Uint8Array): PersonDocumentReceiptV2 {
    const actor = permission.actor;
    const payload = canonicalSha256(value);
    this.coordinatesV2(permission,value); this.requireActiveCoordinates(permission, this.coordinateProjectsV2(value)); assertPersonDocumentCapacityV1(this.database,actor,bytes.byteLength);
    const document_id=`doc_${canonicalSha256({kind:'echo-person-document-id-v1',organization_id:actor.organization_id,membership_id:actor.membership_id,request_id:value.request_id}).slice(7)}` as const;
    const received_at=this.now(); const audienceProjects=value.audience.kind==='projects'?value.audience.project_ids:value.audience.kind==='project'?[value.audience.project_id]:[];
    const receipt: PersonDocumentReceiptV2={...value,kind:'echo-person-document-receipt-v2',document_id,detected_media_type:media,received_at,state:'saved',extraction_state:'extracting'};
    this.database.prepare(`INSERT INTO authority_person_documents_v1(document_id,organization_id,principal_id,membership_id,membership_type,request_id,request_version,filename,title,detected_media_type,original_size,original_sha256,payload_sha256,audience_kind,audience_project_id,submitted_association_project_ids_json,audience_project_ids_json,project_id,received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(document_id,actor.organization_id,actor.principal_id,actor.membership_id,actor.membership_type,value.request_id,2,value.filename,value.title,media,value.content_length,value.sha256,payload,value.audience.kind,value.audience.kind==='project'?value.audience.project_id:null,canonicalJson(value.association_project_ids),canonicalJson(audienceProjects),null,received_at);
    this.database.prepare(`INSERT INTO authority_person_document_originals_v1(document_id,original) VALUES (?,?)`).run(document_id,bytes); this.database.prepare(`INSERT INTO authority_person_document_work_v1(document_id,retry_at) VALUES (?,?)`).run(document_id,received_at);
    for (const project_id of value.association_project_ids) this.database.prepare(`INSERT INTO authority_person_document_associations_v1(document_id,project_id,organization_id,associated_at) VALUES (?,?,?,?)`).run(document_id,project_id,actor.organization_id,received_at);
    for (const project_id of audienceProjects) this.database.prepare(`INSERT INTO authority_person_document_audience_projects_v1(document_id,project_id,organization_id) VALUES (?,?,?)`).run(document_id,project_id,actor.organization_id);
    this.database.prepare(`INSERT INTO authority_person_document_receipts_v1(organization_id,membership_id,request_id,payload_sha256,receipt_json,receipt_sha256,committed_at) VALUES (?,?,?,?,?,?,?)`).run(actor.organization_id,actor.membership_id,value.request_id,payload,canonicalJson(receipt),canonicalSha256(receipt),received_at);
    return receipt;
  }

  reviewTargets(actor: PersonAccessAuthorization, contextId: string, cursor?: string): Extract<DocumentReviewResultV1, { kind: 'choose' }> {
    const scope = canonicalSha256({ kind: 'document-review-targets-v1', actor: this.permissions(actor).actor, context_id: contextId });
    const position = searchCursorDecode(cursor ?? null, scope);
    const rows = this.database.prepare(`
      SELECT d.document_id,d.filename,d.title,d.received_at,coalesce(v.version,1) AS version
      FROM authority_current_person_documents_v1 d
      JOIN authority_person_document_work_v1 w USING(document_id)
      LEFT JOIN authority_person_document_versions_v1 v USING(document_id)
      WHERE ${REVIEW_OWNER} AND ${UNFILED} AND w.extraction_state='ready'
      ${position ? 'AND (d.received_at<? OR (d.received_at=? AND d.document_id>?))' : ''}
      ORDER BY d.received_at DESC,d.document_id LIMIT ?`).all(
        actor.organization_id, actor.principal_id, actor.membership_id, actor.membership_type, REVIEW_DOCUMENT_BYTES_V1,
        ...(position ? [position.received_at, position.received_at, position.document_id] : []), REVIEW_TARGET_PAGE_SIZE_V1 + 1,
      ) as (ReviewTargetV1 & { received_at: string })[];
    const page = rows.slice(0, REVIEW_TARGET_PAGE_SIZE_V1);
    const documents = page.map(({ received_at: _, ...document }) => document);
    const last = page.at(-1);
    if (last && rows.length > page.length) {
      return { kind: 'choose', documents, next_cursor: cursorEncode({ scope, received_at: last.received_at, document_id: last.document_id }) };
    }
    return { kind: 'choose', documents };
  }

  private reviewRow(permission: Permissions, documentId: string): ReviewRow {
    const actor = permission.actor;
    const row = this.database.prepare(`
      SELECT ${DOCUMENT_COLUMNS},coalesce(v.version,1) AS version,coalesce(v.root_document_id,d.document_id) AS root_document_id,
        EXISTS (SELECT 1 FROM authority_current_person_documents_v1 current WHERE current.document_id=d.document_id) AS is_current, ${UNFILED} AS unfiled
      FROM authority_person_documents_v1 d
      JOIN authority_person_document_work_v1 w USING(document_id)
      LEFT JOIN authority_person_document_versions_v1 v USING(document_id)
      WHERE ${REVIEW_OWNER} AND d.document_id=?`).get(
        actor.organization_id, actor.principal_id, actor.membership_id, actor.membership_type, REVIEW_DOCUMENT_BYTES_V1, documentId,
      ) as ReviewRow | undefined;
    if (row === undefined) fail();
    return row;
  }

  reviewVersion(actor: PersonAccessAuthorization, documentId: string): { version: number; current: boolean } {
    const row = this.reviewRow(this.permissions(actor), documentId);
    if (!row.unfiled) fail();
    return { version: row.version, current: row.is_current === 1 };
  }

  reviewOriginal(actor: PersonAccessAuthorization, documentId: string): PersonDocumentOriginalV2 & { version: number; current: boolean; filed: boolean } {
    const permission = this.permissions(actor);
    const row = this.reviewRow(permission, documentId);
    return Object.freeze({
      ...this.originalV2(row, metadataV2(row, this.currentAssociations(row, permission), permission)),
      version: row.version, current: row.is_current === 1, filed: row.unfiled === 0,
    });
  }

  appendReviewVersion(actor: PersonAccessAuthorization, input: { document_id: string; sha256: string; request_id: string; bytes: Uint8Array }, reauthenticate: () => PersonAccessAuthorization): string {
    if (!this.database.inTransaction) throw new Error('Appending a document version requires a review transaction');
    const permission = this.permissions(actor);
    const revision = this.authorizationRevision(actor.organization_id);
    const base = this.reviewRow(permission, input.document_id);
    if (!base.unfiled || base.is_current !== 1 || base.original_sha256 !== input.sha256 || (base.version === 1 && base.extraction_state !== 'ready')) fail('conflict');
    if (input.bytes.byteLength > REVIEW_DOCUMENT_BYTES_V1) fail('invalid_request');

    let value: PersonDocumentUploadMetadataV2;
    let media: PersonDocumentMediaTypeV1;
    try {
      value = validatePersonDocumentUploadMetadataV2({
        schema_version: 2, kind: 'echo-person-document-upload-v2', request_id: input.request_id,
        filename: base.filename, title: base.title, content_length: input.bytes.byteLength,
        sha256: sha256Digest(input.bytes), audience: { kind: 'only_me' }, association_project_ids: [],
      });
      media = assertPersonDocumentOriginalV1(value, input.bytes);
    } catch { return fail('invalid_request'); }
    if (media !== 'text/markdown') fail('invalid_request');
    assertPersonRequestNamespaceV1(this.database, actor, value.request_id, 'document');
    if (this.database.prepare('SELECT 1 FROM authority_person_documents_v1 WHERE organization_id=? AND membership_id=? AND request_id=?')
      .get(actor.organization_id, actor.membership_id, value.request_id)) fail('conflict');

    const { document_id } = this.admitUploadV2(permission, value, media, input.bytes);
    this.database.prepare(`INSERT INTO authority_person_document_versions_v1(document_id,root_document_id,previous_document_id,version)
      VALUES (?,?,?,?)`).run(document_id, base.root_document_id, base.document_id, base.version + 1);
    this.current(actor, permission, reauthenticate);
    if (this.authorizationRevision(actor.organization_id) !== revision) fail('stale_access_state');
    return document_id;
  }

  private originalV2(row: Row, metadata: PersonDocumentMetadataV2): PersonDocumentOriginalV2 {
    const original = this.database.prepare('SELECT original FROM authority_person_document_originals_v1 WHERE document_id=?')
      .get(row.document_id) as { original: Buffer } | undefined;
    if (original === undefined || original.original.byteLength !== row.original_size || sha256Digest(original.original) !== row.original_sha256) fail('invalid_output');
    return Object.freeze({ metadata: immutable(metadata), bytes: original.original });
  }

  private currentAssociations(row: Row, permission: Permissions): readonly ProjectIdV1[] {
    const granted = new Set(permission.grants.map((grant) => grant.project_id));
    return Object.freeze((this.database.prepare(`SELECT project_id FROM authority_person_document_associations_v1 WHERE document_id=? AND organization_id=? ORDER BY project_id`).all(row.document_id,row.organization_id) as {project_id:ProjectIdV1}[]).map(value => value.project_id).filter((project_id) => granted.has(project_id)));
  }
  readV2(actor: PersonAccessAuthorization, request: DocumentReadRequestV1, reauthenticate: () => PersonAccessAuthorization): PersonDocumentStatusV2 | PersonDocumentOriginalV2 | PersonDocumentSearchResultV2 {
    if (request.operation === 'search') { if (request.request.schema_version !== 2) fail('invalid_request'); return this.searchV2(actor, request.request, reauthenticate); }
    return this.transaction(() => {
      const permission=this.permissions(actor); const revision=this.authorizationRevision(actor.organization_id); let row: Row;
      if (request.operation === 'status') { row=this.database.prepare(`${SELECT} WHERE d.organization_id=? AND d.membership_id=? AND d.request_id=?`).get(actor.organization_id,actor.membership_id,request.request_id) as Row; if(!row)fail(); }
      else { row=this.row(permission,request.document_id); const selected=request.project_id??null; this.requireProject(permission,selected); if(selected!==null&&!this.database.prepare(`SELECT 1 FROM authority_person_document_associations_v1 WHERE document_id=? AND project_id=? AND organization_id=?`).get(row.document_id,selected,row.organization_id))fail(); }
      if (request.operation === 'status' && !this.receiptVisibleV2(permission, { association_project_ids: storedProjectIdsV1(row.submitted_association_project_ids_json), audience: storedUploadAudienceV3(row) })) {
        return immutable(this.auditRead(actor,permission,revision,reauthenticate,request.operation,savedV2(row)));
      }
      const meta=metadataV2(row,request.operation === 'status' ? storedProjectIdsV1(row.submitted_association_project_ids_json) : this.currentAssociations(row,permission),permission);
      const response=request.operation==='original' ? this.originalV2(row, meta) : meta;
      const audited=this.auditRead(actor,permission,revision,reauthenticate,request.operation,response);
      return 'bytes' in audited ? audited : immutable(audited);
    });
  }
  private acl(permission: Permissions): {sql:string;args:string[]} {
    const projects = permission.grants.map(g => g.project_id);
    const membershipProjects = projects.map(() => '?').join(',') || 'NULL';
    return { sql:`d.organization_id=? AND (d.audience_kind='team' OR (d.audience_kind='only_me' AND d.membership_id=?) OR (d.audience_kind='project' AND d.audience_project_id IN (${membershipProjects})) OR (d.audience_kind='projects' AND EXISTS (SELECT 1 FROM authority_person_document_audience_projects_v1 audience WHERE audience.document_id=d.document_id AND audience.organization_id=d.organization_id AND audience.project_id IN (${membershipProjects}))))`, args:[permission.actor.organization_id,permission.actor.membership_id,...projects,...projects] };
  }
  private row(permission: Permissions, id: string): Row { const acl = this.acl(permission); const row = this.database.prepare(`${SELECT} WHERE ${acl.sql} AND d.document_id=?`).get(...acl.args,id) as Row|undefined; if (!row) fail(); return row; }
  private authorizationRevision(organizationId:string):number {
    const state=this.database.prepare('SELECT revision FROM authority_project_authorization_state_v1 WHERE organization_id=?').get(organizationId) as {revision:number}|undefined;
    if(!state)fail('stale_access_state');
    return state.revision;
  }
  private searchV2(actor: PersonAccessAuthorization, request: PersonDocumentSearchV2, reauthenticate: () => PersonAccessAuthorization): PersonDocumentSearchResultV2 {
    return this.transaction(() => {
      const permission=this.permissions(actor); const revision=this.authorizationRevision(actor.organization_id); this.requireProject(permission,request.project_id);
      const scope=canonicalSha256({kind:'document-search-v2',membership_id:permission.actor.membership_id,organization_id:permission.actor.organization_id,project_id:request.project_id,query:request.query,limit:request.limit}); const position=searchCursorDecode(request.cursor,scope); const acl=this.acl(permission); const query=request.query.normalize('NFC').toLowerCase(); const fts='"'+query.replace(/"/g,'""')+'"';
      const sql=`${CURRENT_SELECT} WHERE ${acl.sql} ${request.project_id===null?'':'AND EXISTS (SELECT 1 FROM authority_person_document_associations_v1 a WHERE a.document_id=d.document_id AND a.organization_id=d.organization_id AND a.project_id=?)'} ${query===''?'':`AND (echo_document_title_contains_v1(d.title, ?)=1 OR EXISTS (SELECT 1 FROM authority_person_document_text_v1 t JOIN authority_person_document_text_fts_v1 f ON f.rowid=t.chunk_id WHERE t.document_id=d.document_id AND authority_person_document_text_fts_v1 MATCH ?))`} ${position===null?'':'AND (d.received_at<? OR (d.received_at=? AND d.document_id>?))'} ORDER BY d.received_at DESC,d.document_id LIMIT ?`;
      const args:(string|number)[]=[...acl.args]; if(request.project_id!==null)args.push(request.project_id); if(query!=='')args.push(query,fts);if(position!==null)args.push(position.received_at,position.received_at,position.document_id);args.push(request.limit+1); const rows=this.database.prepare(sql).all(...args) as Row[];
      const documents: PersonDocumentSearchResultV2['documents'][number][]=[];
      for(const row of rows.slice(0,request.limit)) { const chunk=this.database.prepare(`SELECT anchor_kind,anchor_start,text FROM authority_person_document_text_v1 WHERE document_id=? ${query===''?'':`AND chunk_id IN (SELECT rowid FROM authority_person_document_text_fts_v1 WHERE authority_person_document_text_fts_v1 MATCH ?)`} ORDER BY ordinal LIMIT 1`).get(...(query===''?[row.document_id]:[row.document_id,fts])) as {anchor_kind:'page'|'paragraph';anchor_start:number;text:string}|undefined; let excerpt:string|null=null; if(chunk){const match=query===''?0:Math.max(0,chunk.text.toLowerCase().indexOf(query));const before=Array.from(chunk.text.slice(0,match)).length;excerpt=Array.from(chunk.text).slice(Math.max(0,before-80),Math.max(0,before-80)+240).join('');} const item={...metadataV2(row,this.currentAssociations(row,permission),permission),excerpt,anchor:chunk?{kind:chunk.anchor_kind,start:chunk.anchor_start}:null}; if(Buffer.byteLength(canonicalJson({documents:[...documents,item]}))>28000)break;documents.push(item); }
      const last=documents.at(-1); const response:PersonDocumentSearchResultV2={schema_version:2,kind:'echo-person-document-search-result-v2',documents,next_cursor:rows.length>documents.length&&last?cursorEncode({scope,received_at:last.received_at,document_id:last.document_id}):null}; return immutable(this.auditRead(actor,permission,revision,reauthenticate,'search',response));
    });
  }
  private workAuthorization(row: Row): string|undefined {
    try {
      const source={document_id:row.document_id,original_sha256:row.original_sha256,organization_id:row.organization_id};
      if(row.audience_kind==='project'){
        if(!this.database.prepare('SELECT 1 FROM authority_projects_v1 WHERE organization_id=? AND project_id=?').get(row.organization_id,row.audience_project_id))return undefined;
        return canonicalSha256({...source,custody:'project',project_id:row.audience_project_id});
      }
      if(row.audience_kind==='projects'){
        const ids=storedProjectIdsV1(row.audience_project_ids_json);
        const links=(this.database.prepare('SELECT project_id FROM authority_person_document_audience_projects_v1 WHERE document_id=? AND organization_id=? ORDER BY project_id').pluck().all(row.document_id,row.organization_id) as ProjectIdV1[]);
        if(canonicalJson(ids)!==canonicalJson(links)||ids.some((project_id)=>!this.database.prepare('SELECT 1 FROM authority_projects_v1 WHERE organization_id=? AND project_id=?').get(row.organization_id,project_id)))return undefined;
        return canonicalSha256({...source,custody:'projects',project_ids:ids});
      }
      if(row.audience_kind==='team'){
        if(!this.database.prepare('SELECT 1 FROM authority_metadata WHERE organization_id=?').get(row.organization_id))return undefined;
        return canonicalSha256({...source,custody:'organization'});
      }
      return canonicalSha256({...source,custody:'membership',actor:this.permissions(row).actor});
    }catch{return undefined;}
  }
  claimExtraction(): DocumentExtractionClaimV1|undefined {
    return this.transaction(()=>{
      const now=this.now();
      if(this.database.prepare(`SELECT 1 FROM authority_person_document_work_v1 WHERE state='processing' AND lease_expires_at>? LIMIT 1`).get(now))return undefined;
      const candidate=this.database.prepare(`${SELECT} WHERE (w.state='pending' AND w.retry_at<=?) OR (w.state='processing' AND w.lease_expires_at<=?) ORDER BY d.received_at,d.document_id LIMIT 1`).get(now,now) as Row|undefined;
      if(!candidate)return undefined;
      const state=this.database.prepare(`SELECT attempts FROM authority_person_document_work_v1 WHERE document_id=?`).get(candidate.document_id) as {attempts:number};
      const authorization_sha256=this.workAuthorization(candidate);
      if(!authorization_sha256||state.attempts>=3){this.finishUnavailable(candidate.document_id,!authorization_sha256?'Uploader access changed before extraction':'Extraction retry budget exhausted');return undefined;}
      const original=this.database.prepare(`SELECT original FROM authority_person_document_originals_v1 WHERE document_id=?`).get(candidate.document_id) as {original:Buffer};
      if(sha256Digest(original.original)!==candidate.original_sha256)fail('invalid_output');
      const lease_token=randomUUID(); const expires=new Date(Date.parse(now)+60000).toISOString();
      this.database.prepare(`UPDATE authority_person_document_work_v1 SET state='processing',attempts=attempts+1,lease_token=?,lease_expires_at=? WHERE document_id=?`).run(lease_token,expires,candidate.document_id);
      return claimFromRow(candidate,original.original,lease_token,authorization_sha256);
    });
  }
  private finishUnavailable(id:string,detail:string):void {this.database.prepare(`UPDATE authority_person_document_work_v1 SET state='complete',extraction_state='unavailable',extraction_detail=?,lease_token=NULL,lease_expires_at=NULL WHERE document_id=?`).run(detail,id);}
  completeExtraction(claim:DocumentExtractionClaimV1,result:DocumentExtractionResultV1):boolean {
    return this.transaction(()=>{
      const work=this.database.prepare(`SELECT state,lease_token,lease_expires_at,attempts FROM authority_person_document_work_v1 WHERE document_id=?`).get(claim.document_id) as {state:string;lease_token:string|null;lease_expires_at:string|null;attempts:number}|undefined;
      if(!work||work.state!=='processing'||work.lease_token!==claim.lease_token||work.lease_expires_at!<=this.now())return false;
      const row=this.database.prepare(`${SELECT} WHERE d.document_id=?`).get(claim.document_id) as Row;
      if(this.workAuthorization(row)!==claim.authorization_sha256){this.finishUnavailable(row.document_id,'Uploader access changed during extraction');return false;}
      const states=['ready','partial','no_text','encrypted','malformed','limit_exceeded','timed_out','unsupported','unavailable'];
      if(result.sourceSha256!==row.original_sha256||!states.includes(result.status)||typeof result.extractorVersion!=='string'||Buffer.byteLength(result.extractorVersion)<1||Buffer.byteLength(result.extractorVersion)>512||!Array.isArray(result.chunks)||result.chunks.length>4096||(result.message!==null&&(typeof result.message!=='string'||Buffer.byteLength(result.message)>512||/[\u0000-\u001f\u007f-\u009f]/u.test(result.message))))fail('invalid_output');
      if(result.status!=='ready'&&result.status!=='partial'&&result.chunks.length!==0)fail('invalid_output');
      if((result.status==='unavailable'||result.status==='timed_out')&&work.attempts<3){
        const retryAt=new Date(Date.parse(this.now())+Math.min(60000,1000*2**(work.attempts-1))).toISOString();
        this.database.prepare(`UPDATE authority_person_document_work_v1 SET state='pending',retry_at=?,extraction_detail=?,lease_token=NULL,lease_expires_at=NULL WHERE document_id=?`).run(retryAt,'Temporary extraction failure; retry scheduled',row.document_id);
        return true;
      }
      const terminalMessage=result.status==='timed_out'?'Extraction timed out after 3 attempts':result.status==='unavailable'?'Extraction unavailable after 3 attempts':result.message;
      let total=0;
      for(const chunk of result.chunks){if(!['page','paragraph'].includes(chunk.anchor_kind)||!Number.isSafeInteger(chunk.anchor_start)||chunk.anchor_start<1||typeof chunk.text!=='string'||Buffer.from(chunk.text).toString('utf8')!==chunk.text||Buffer.byteLength(chunk.text)<1||Buffer.byteLength(chunk.text)>PERSON_DOCUMENT_TEXT_CHUNK_MAX_BYTES)fail('invalid_output');total+=Buffer.byteLength(chunk.text);}
      if(total>PERSON_DOCUMENT_EXTRACTED_TEXT_MAX_BYTES||(result.status==='ready'&&total===0))fail('invalid_output');
      const storedChunks=result.chunks;
      if(storedChunks.length>4096)fail('invalid_output');
      const insert=this.database.prepare(`INSERT INTO authority_person_document_text_v1(document_id,ordinal,anchor_kind,anchor_start,text,extractor) VALUES (?,?,?,?,?,?)`);
      storedChunks.forEach((chunk,ordinal)=>insert.run(row.document_id,ordinal,chunk.anchor_kind,chunk.anchor_start,chunk.text,result.extractorVersion));
      const original=this.database.prepare('SELECT original FROM authority_person_document_originals_v1 WHERE document_id=?').get(row.document_id) as {original:Buffer}|undefined;
      if(!original||original.original.byteLength!==row.original_size||sha256Digest(original.original)!==row.original_sha256)fail('invalid_output');
      const verifiedClaim=claimFromRow(row,original.original,claim.lease_token,claim.authorization_sha256);
      const source=personDocumentSourceEnvelopeV1(verifiedClaim);
      this.sourceAdmission.admit({scope:verifiedClaim.source_scope,source});
      this.sourceAdmission.recordRepresentation({organization_id:row.organization_id,source_id:source.item.source_id,revision_id:source.revision.revision_id,processor_version:result.extractorVersion,content:{schema_version:1,kind:'document-text',status:result.status,message:terminalMessage,chunks:storedChunks}});
      this.database.prepare(`UPDATE authority_person_document_work_v1 SET state='complete',extraction_state=?,extraction_detail=?,extractor=?,extracted_text_bytes=?,lease_token=NULL,lease_expires_at=NULL WHERE document_id=?`).run(result.status,terminalMessage,result.extractorVersion,total,row.document_id);
      return true;
    });
  }
  associate(actor:PersonAccessAuthorization,request:PersonDocumentAssociateV1,reauthenticate:()=>PersonAccessAuthorization):PersonDocumentAssociationReceiptV1 {
    return new SqlitePersonDocumentAssociationRepositoryV1(this.database,this.now).associate(actor,request,reauthenticate);
  }
  dissociate(actor:PersonAccessAuthorization,request:PersonDocumentDissociateV1,reauthenticate:()=>PersonAccessAuthorization):PersonDocumentAssociationReceiptV1 {
    return new SqlitePersonDocumentAssociationRepositoryV1(this.database,this.now).dissociate(actor,request,reauthenticate);
  }

}
