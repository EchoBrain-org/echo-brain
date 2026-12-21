export type DocumentReviewRequestV1 = { context_id: string } & (
  | { op: 'open' }
  | { op: 'prepare'; document_id: string }
  | { op: 'correct'; token: string; replacement: string }
  | { op: 'discard'; token: string }
  | { op: 'approve' | 'undo'; token: string; request_id: string }
);
export type ReviewTargetV1 = { document_id: string; filename: string; title: string; version: number };
export type DocumentReviewResultV1 =
  | { kind: 'choose'; documents: ReviewTargetV1[] }
  | { kind: 'draft'; token: string; document: ReviewTargetV1; original: string; expected: string; replacement: string }
  | { kind: 'saved' | 'restored'; token: string; document: ReviewTargetV1; text: string; current: boolean }
  | { kind: 'stopped'; message: string };
