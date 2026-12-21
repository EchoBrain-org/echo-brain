import type { DocumentReviewRequestV1, DocumentReviewResultV1 } from '@echo-brain/organization-api';

export interface PersonDocumentReviewsHttpApplicationV1 {
  review(input: { access_token: string; request: DocumentReviewRequestV1; signal: AbortSignal }): Promise<DocumentReviewResultV1>;
}
