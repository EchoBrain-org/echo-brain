import type { PersonRunsRequestV1, PersonRunsResultsV1 } from '@echo-brain/organization-api';

type RequestOf<K extends PersonRunsRequestV1['operation']> = Extract<PersonRunsRequestV1, { readonly operation: K }>;
type Input<K extends PersonRunsRequestV1['operation']> = { readonly access_token: string; readonly meeting_sources?: true; readonly request: RequestOf<K>; readonly signal?: AbortSignal };

/** Durable research runs and the open items a finished impact run found (open items and Home v1, section 7). */
export interface PersonTriggerRunsHttpApplicationV1 {
  list(input: { readonly access_token: string; readonly signal?: AbortSignal }): Promise<PersonRunsResultsV1['list']>;
  start(input: Input<'start'>): Promise<PersonRunsResultsV1['start']>;
  /** Starts the caller's oldest queued impact check, as `start` starts one by id; the desktop sends it with each change check. */
  next(input: Input<'next'>): Promise<PersonRunsResultsV1['next']>;
  retry(input: Input<'retry'>): Promise<PersonRunsResultsV1['retry']>;
  view(input: Input<'view'>): Promise<PersonRunsResultsV1['view']>;
  home(input: Input<'home'>): Promise<PersonRunsResultsV1['home']>;
  items(input: Input<'items'>): Promise<PersonRunsResultsV1['items']>;
  item(input: Input<'item'>): Promise<PersonRunsResultsV1['item']>;
  send(input: Input<'send'>): Promise<PersonRunsResultsV1['send']>;
  set_state(input: Input<'set_state'>): Promise<PersonRunsResultsV1['set_state']>;
  assign(input: Input<'assign'>): Promise<PersonRunsResultsV1['assign']>;
  /** Sends or dismisses one unsent follow-up that came from a chat (ADR-0053). */
  send_item(input: Input<'send_item'>): Promise<PersonRunsResultsV1['send_item']>;
  /** Changes the text or due date of a follow-up that came from a chat (ADR-0053). */
  edit(input: Input<'edit'>): Promise<PersonRunsResultsV1['edit']>;
  close(): void;
}
