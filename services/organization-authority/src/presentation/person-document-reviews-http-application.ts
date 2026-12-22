import type { DocumentReviewRequestV1, DocumentReviewResultV1 } from '@echo-brain/organization-api';

export interface PersonDocumentReviewsHttpApplicationV1 {
  review(input: {
    access_token: string; request: DocumentReviewRequestV1; signal: AbortSignal;
    /** Called once, just before a model is asked: from here the reply may take longer than a proxy waits in silence. */
    on_model_start?: () => void;
  }): Promise<DocumentReviewResultV1>;
}
