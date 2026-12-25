interface PersonSourceCheckReadV1 { readonly access_token: string; readonly signal?: AbortSignal }

/**
 * Content-free: never a ticket's or a page's text. What the caller cannot read is left out, never named; a read that
 * fails for any other reason rejects.
 */
export type PersonSourceCheckV1 = PersonTicketCheckV1 | PersonPageCheckV1;

export interface PersonTicketCheckV1 {
  readonly kind: 'ticket';
  readonly tool_id: string;
  readonly external_scope_id: string | ((access_token: string) => string | undefined);
  /** At most 100 ids, in two calls. */
  readable(input: PersonSourceCheckReadV1 & { readonly ticket_ids: readonly string[] }): Promise<ReadonlySet<string>>;
}

export interface PersonPageCheckV1 {
  readonly kind: 'page';
  readonly tool_id: string;
  readonly external_scope_id: string | ((access_token: string) => string | undefined);
  /** At most 100 ids, in two calls. */
  versions(input: PersonSourceCheckReadV1 & { readonly page_ids: readonly string[] }): Promise<ReadonlyMap<string, string>>;
}
