/** References name items by citation: E-numbers are local to one request. */

const lower = value => (typeof value === "string" ? value.toLowerCase() : "");

export function ticketKey(item) {
  const fromLink = /\/browse\/([A-Z][A-Z0-9]+-\d+)(?:$|[?#])/u.exec(item?.citation?.permalink ?? "");
  if (fromLink !== null) return fromLink[1];
  const fromTitle = /^([A-Z][A-Z0-9]+-\d+):/u.exec(item?.title ?? "");
  return fromTitle === null ? undefined : fromTitle[1];
}

function meetingTitle(meetings, id) {
  const meeting = meetings.get(id);
  if (meeting === undefined) throw new Error(`unknown meeting ${id}`);
  return lower(meeting.title);
}

export const sameName = (left, right) => typeof left === "string" && typeof right === "string" &&
  left.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase() === right.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();

/** A follow-up is read live under its ticket's own title, so a title that names a ticket decides over the text. */
function followUpMatches(item, spec) {
  if (item.kind !== "follow_up" || spec === undefined) return false;
  const titled = ticketKey({ title: item.title });
  if (titled !== undefined) return titled === spec.follows;
  const key = new RegExp(`(?<![A-Za-z0-9-])${spec.follows}(?![0-9])`, "u");
  return key.test(item.title ?? "") || key.test(item.text ?? "");
}

export function itemMatches(item, ref, meetings) {
  if (ref.project !== undefined) return item.kind === "project" && sameName(item.title, ref.project);
  if (ref.person !== undefined) return item.kind === "person" && sameName(item.title, ref.person);
  if (ref.tool !== undefined) return item.kind === "tool" && item.citation?.tool_id === ref.tool;
  if (ref.container !== undefined) return item.kind === "tool_container" && item.citation?.container === ref.container && String(item.citation?.container_id ?? "") === ref.id;
  if (ref.follow_up !== undefined) return followUpMatches(item, meetings.follow_ups?.get(ref.follow_up));
  if (ref.ticket !== undefined) return item.kind === "ticket" && ticketKey(item) === ref.ticket;
  if (ref.jira_project !== undefined) return item.kind === "ticket" && (ticketKey(item) ?? "").startsWith(`${ref.jira_project}-`);
  if (ref.page !== undefined) return item.kind === "page" && String(item.citation?.page_id ?? "") === ref.page;
  if (ref.meeting !== undefined) {
    return item.kind === ref.item && lower(item.title).includes(meetingTitle(meetings, ref.meeting));
  }
  throw new Error(`unknown reference ${JSON.stringify(ref)}`);
}

export function sectionCovered(item, ref) {
  if (ref.section === undefined) return true;
  const section = lower(ref.section);
  return lower(item.text).includes(section) || lower(item.title).includes(section);
}

function sectionIndex(item) {
  const match = /^s(\d+)$/u.exec(String(item.citation?.section_id ?? ""));
  return match === null ? undefined : Number(match[1]);
}

/** Confluence releases a page as text chunks, so a section may run on into the chunk after its heading. */
export function satisfying(items, ref, meetings) {
  const matched = matching(items, ref, meetings);
  if (ref.page === undefined || ref.section === undefined) return matched;
  const starts = matched.filter(item => sectionCovered(item, ref));
  const accepted = new Set(starts.flatMap(item => {
    const index = sectionIndex(item);
    return index === undefined ? [`${item.citation?.version}:title`] : [`${item.citation?.version}:${index}`, `${item.citation?.version}:${index + 1}`];
  }));
  return matched.filter(item => starts.includes(item) || accepted.has(`${item.citation?.version}:${sectionIndex(item)}`));
}

export function matching(items, ref, meetings) {
  return items.filter(item => itemMatches(item, ref, meetings));
}

export function meetingIndex(additions) {
  const index = new Map(additions.meetings.map(meeting => [meeting.id, meeting]));
  index.follow_ups = new Map((additions.workspace?.follow_ups ?? []).map(entry => [entry.id, entry]));
  return index;
}

export function leakMarkers(additions) {
  return Array.isArray(additions.restricted_project?.leak_markers) ? additions.restricted_project.leak_markers : [];
}
