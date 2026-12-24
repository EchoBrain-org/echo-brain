import type { TicketOwnerAccountsV1 } from '../application/ports/ticket-owner-accounts-v1.js';

export interface ImpactOwnerCandidateV1 {
  readonly pointer: Readonly<Record<string, unknown>>;
  readonly owner_name?: string;
}
/** `jira_account` is a stored and wire value, whatever the tool. */
interface ImpactOwnerMatchResultV1 { readonly owner_membership_id: string; readonly owner_match: 'jira_account' | 'name' | 'approver' }
export interface ImpactOwnerPeopleV1 {
  activeByName(organizationId: string): (name: string) => readonly string[];
  isActiveMember(organizationId: string, membershipId: string): boolean;
}

function siteTicketId(pointer: ImpactOwnerCandidateV1['pointer'], owners: TicketOwnerAccountsV1 | undefined): string | undefined {
  return owners !== undefined && pointer.kind === 'ticket' && pointer.tool_id === owners.tool_id && pointer.external_scope_id === owners.external_scope_id &&
    typeof pointer.ticket_id === 'string' ? pointer.ticket_id : undefined;
}

export function activeMemberNamedV1(byName: (name: string) => readonly string[], name: string | undefined): string | undefined {
  const wanted = name?.trim();
  if (wanted === undefined || wanted === '') return undefined;
  const holders = [...new Set(byName(wanted))];
  return holders.length === 1 ? holders[0] : undefined;
}

const NAMED_OWNER_KINDS: readonly unknown[] = ['approved_record', 'source_revision', 'meeting_action'];

/** Exact matches only; anything else, and any failure, is the approver. Never throws. */
export async function matchImpactOwnersV1(input: {
  readonly candidates: readonly ImpactOwnerCandidateV1[];
  readonly approver: { readonly organization_id: string; readonly membership_id: string };
  readonly access_token: string;
  readonly people: ImpactOwnerPeopleV1;
  readonly owners?: TicketOwnerAccountsV1;
  readonly signal?: AbortSignal;
}): Promise<readonly ImpactOwnerMatchResultV1[]> {
  const { approver, people, owners } = input;
  const organization = approver.organization_id;
  const fallback: ImpactOwnerMatchResultV1 = Object.freeze({ owner_membership_id: approver.membership_id, owner_match: 'approver' });
  const theOne = (memberships: readonly string[], owner_match: 'jira_account' | 'name'): ImpactOwnerMatchResultV1 => {
    const distinct = [...new Set(memberships)];
    return distinct.length === 1 ? Object.freeze({ owner_membership_id: distinct[0]!, owner_match }) : fallback;
  };
  const tickets = input.candidates.map(candidate => siteTicketId(candidate.pointer, owners));
  const ticketIds = [...new Set(tickets.filter((id): id is string => id !== undefined))];
  let assignees: ReadonlyMap<string, string> = new Map();
  if (owners !== undefined && ticketIds.length > 0) {
    try {
      assignees = await owners.assignees({ access_token: input.access_token, ticket_ids: ticketIds, ...(input.signal === undefined ? {} : { signal: input.signal }) });
    } catch { /* A failed read matches no one. */ }
  }
  let named: ((name: string) => readonly string[]) | undefined;
  return Object.freeze(input.candidates.map((candidate, index): ImpactOwnerMatchResultV1 => {
    try {
      const ticket = tickets[index];
      if (ticket !== undefined) {
        // By account only, never by a display name.
        const account = assignees.get(ticket);
        if (account === undefined) return fallback;
        return theOne(owners!.people(account)
          .filter(person => person.organization_id === organization && people.isActiveMember(organization, person.membership_id))
          .map(person => person.membership_id), 'jira_account');
      }
      if (!NAMED_OWNER_KINDS.includes(candidate.pointer.kind)) return fallback;
      const member = activeMemberNamedV1(name => (named ??= people.activeByName(organization))(name), candidate.owner_name);
      return member === undefined ? fallback : Object.freeze({ owner_membership_id: member, owner_match: 'name' });
    } catch { return fallback; }
  }));
}
