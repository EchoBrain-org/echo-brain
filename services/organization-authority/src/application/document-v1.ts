import type { PersonDocumentStatusV2, PersonDocumentMetadataV2, PersonDocumentSearchResultV2 } from '@echo-brain/organization-api';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import type { PersonDocumentApplicationV1, PersonDocumentRepositoryV1, DocumentReadRequestV1, PersonDocumentOriginalV2 } from './ports/document-v1.js';
interface PersonDocumentApplicationDependenciesV1 { readonly authenticate: (accessToken: string) => PersonAccessAuthorization; readonly repository: PersonDocumentRepositoryV1; readonly on_original_saved?: () => void }
export function createPersonDocumentApplicationV1(dependencies: PersonDocumentApplicationDependenciesV1): PersonDocumentApplicationV1 {
  const { authenticate, repository } = dependencies;
  const read = (token: string, request: DocumentReadRequestV1) => repository.readV2(authenticate(token), request, () => authenticate(token));
  return {
    associate(token, request) { return repository.associate(authenticate(token), request, () => authenticate(token)); },
    dissociate(token, request) { return repository.dissociate(authenticate(token), request, () => authenticate(token)); },
    preflightV2(token, metadata) { repository.preflightV2(authenticate(token), metadata); },
    uploadV2(token, metadata, bytes) { const saved = repository.uploadV2(authenticate(token), metadata, bytes, () => authenticate(token)); try { dependencies.on_original_saved?.(); } catch {} return saved; },
    searchV2(token, request) { return read(token, { operation: 'search', request }) as PersonDocumentSearchResultV2; },
    statusV2(token, request_id) { return read(token, { operation: 'status', request_id }) as PersonDocumentStatusV2; },
    readV2(token, document_id, scope = {}) { return read(token, { operation: 'metadata', document_id, project_id: scope.project_id ?? null }) as PersonDocumentMetadataV2; },
    originalV2(token, document_id, scope = {}) { return read(token, { operation: 'original', document_id, project_id: scope.project_id ?? null }) as PersonDocumentOriginalV2; },
  };
}
