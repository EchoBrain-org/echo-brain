import type {
  PersonAnswerRequestV3, PersonAnswerResponseV8, PersonAskTimeContextV1, PersonAskProgressStepEventV3, PersonAskReceiptV3,
} from '@echo-brain/organization-api';

export interface PersonAnswerHttpInputV1 {
  readonly access_token: string;
  readonly request: PersonAnswerRequestV3;
  readonly time_context?: PersonAskTimeContextV1;
  readonly signal?: AbortSignal;
}

/**
 * `on_start` runs once, after the request is authenticated and validated and before any research: a failure before it
 * is the JSON error, and one after it travels in the stream.
 */
export interface PersonAnswerV7HttpApplication {
  askWithProgress(input: PersonAnswerHttpInputV1 & {
    readonly on_start: () => void;
    readonly on_progress: (event: PersonAskProgressStepEventV3) => void;
  }): Promise<{ readonly response: PersonAnswerResponseV8; readonly receipt: PersonAskReceiptV3 }>;
}
