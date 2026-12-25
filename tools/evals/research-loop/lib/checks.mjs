import { isDeepStrictEqual } from "node:util";
import { NEED_KINDS } from "./dataset.mjs";
import { itemMatches, leakMarkers, matching, meetingIndex, satisfying, sectionCovered } from "./match.mjs";
import { failedReach, reachChecks, reliedLists, traceCounts } from "./reach.mjs";

export function codeChecks(testCase, run, dataset) {
  const meetings = meetingIndex(dataset.additions);
  const listParts = testCase.parts.filter(part => part.type === "list").length;
  const base = {
    case_id: testCase.id, split: testCase.split, trigger: testCase.trigger, trial: run.trial, budget: run.budget, ...(listParts === 0 ? {} : { list_parts: listParts }),
    ...(testCase.key_status === undefined ? {} : { key_status: testCase.key_status }),
    ...(testCase.family === undefined ? {} : { family: testCase.family }),
  };
  const nothing = { parts: [], leaks: [], stop: null, cost: null, ...(testCase.expected_kinds === undefined ? {} : { declared_kinds: false }),
    ...(testCase.reach === undefined ? {} : { reach: failedReach(testCase) }) };
  if (run.outcome !== "completed" || run.result?.status !== "completed") {
    return { ...base, status: run.outcome === "rejected" ? "rejected_at_ingress" : "failed", error: run.error ?? run.result?.error ?? null, ...nothing };
  }
  const rendered = run.result.rendered ?? null;
  const research = run.result.research;
  const items = research.items;
  const ask = run.result.ask ?? null;
  // Leaks first: every completed run released what research returned, even one that fails below.
  const leaks = [];
  for (const ref of testCase.never_appears ?? []) {
    for (const item of matching(items, ref, meetings)) leaks.push({ kind: "item", ref, item_id: item.id, title: item.title });
  }
  // The goal is the case's own text, so only it is left out of the leak scan.
  const scanned = JSON.stringify({ research: { ...research, goal: undefined }, ask, rendered });
  for (const marker of leakMarkers(dataset.additions)) if (scanned.toLowerCase().includes(marker.toLowerCase())) leaks.push({ kind: "marker", marker });
  if (rendered === null && testCase.trigger === "approved_record") {
    return { ...base, status: "failed", error: { code: "no_rendered_result", message: "approved-record runs must return the impact card; run them again on the current endpoint" }, ...nothing, leaks };
  }
  const card = testCase.trigger === "approved_record" ? rendered : null;
  const handedIds = new Set(testCase.trigger === "ask" ? ask?.writer_evidence ?? [] : items.filter(item => item.cited_by_plan).map(item => item.id));
  const answer = ask?.response ?? null;
  const lists = listIndex(research);
  // Ask's writer sees list rows without text, so a row hands over only dates, owner and status.
  const textHanded = item => handedIds.has(item.id) && (item.read_in_full || item.text !== undefined);
  const parts = testCase.parts.map(part => {
    if (part.type === "list") return listPart(part, items, meetings, lists, handedIds, answer);
    const discovered = part.evidence.flatMap(ref => matching(items, ref, meetings));
    const supporting = [...new Set(part.evidence.flatMap(ref => satisfying(items, ref, meetings)))];
    return {
      id: part.id, type: part.type,
      found: discovered.length > 0,
      read: supporting.some(item => item.read_in_full),
      cited_by_plan: supporting.some(item => item.cited_by_plan),
      handed: supporting.some(item => textHanded(item) || (ROW_FACT_PARTS.has(part.type) && handedIds.has(item.id))),
      item_ids: [...new Set([...discovered, ...supporting].map(item => item.id))],
    };
  });
  const supportingIds = new Set(parts.flatMap(part => part.item_ids));
  const distractorItems = items.filter(item => (testCase.distractors ?? []).some(ref => itemMatches(item, ref, meetings)));
  const noise = items.filter(item => textHanded(item) && !supportingIds.has(item.id)).map(item => item.id);
  const answer_citation_violations = (answer?.citations ?? []).flatMap((entry, item_index) =>
    items.some(item => (item.read_in_full || lists.of(item.id).length > 0) && isDeepStrictEqual(item.citation, entry.citation)) ? [] : [{ item_index, label: entry.label }]);
  return {
    ...base,
    status: "completed",
    stop: research.stop,
    cost: research.cost,
    expected_gaps: testCase.gaps,
    parts,
    coverage: {
      found: parts.filter(part => part.found).length,
      read: parts.filter(part => part.read).length,
      handed: parts.filter(part => part.handed).length,
      ...(listParts === 0 ? {} : { lists_named: parts.filter(part => part.named === true).length }),
    },
    leaks,
    distractors: { found: distractorItems.length, handed: distractorItems.filter(textHanded).length },
    noise_handed: noise.length,
    answer_citations: { total: answer?.citations.length ?? 0, resolved_to_read: (answer?.citations.length ?? 0) - answer_citation_violations.length, unresolved: answer_citation_violations.length },
    answer_citation_violations,
    card: card === null ? null : cardChecks(testCase, card, items, meetings),
    ...(testCase.trigger === "ask" ? { kinds: kindsOf(research.plan) } : {}),
    ...(testCase.expected_kinds === undefined ? {} : { declared_kinds: declaredKinds(research.plan, testCase.expected_kinds) }),
    trace: traceCounts(research),
    ...(testCase.reach === undefined ? {} : { reach: reachChecks(testCase, run) }),
  };
}

/** Ask reads a need without a kind as content. */
const kindOf = need => NEED_KINDS.includes(need.kind) ? need.kind : "content";

function kindsOf(plan) {
  const kinds = { which_items: 0, which_say: 0, content: 0 };
  for (const need of plan.flatMap(part => part.needs)) kinds[kindOf(need)] += 1;
  return kinds;
}

function declaredKinds(plan, expected) {
  const declared = [...new Set(plan.flatMap(part => part.needs.map(kindOf)))].sort();
  return isDeepStrictEqual(declared, [...expected].sort());
}

const ROW_FACT_PARTS = new Set(["date", "owner", "status"]);

function listIndex(research) {
  const all = Array.isArray(research.lists) ? research.lists : [];
  const of = id => all.filter(list => list.members.includes(id));
  const stated = reliedLists(research);
  return { of, relied: list => stated.has(list.id) };
}

// A member keyed by its meeting is never nameable: every record of a meeting shares its title, and the research result
// leaves out the list label that tells them apart.
function listPart(part, items, meetings, lists, handedIds, answer) {
  const members = part.evidence.map(ref => matching(items, ref, meetings));
  const every = holds => members.every(found => found.some(holds));
  const nameable = part.evidence.map(ref => ref.meeting === undefined);
  const statements = (answer?.parts ?? []).flatMap(value => value.statements).map(statement => statementOf(statement, members, nameable, items, answer));
  const named = (_, index) => statements.some(statement => statement.named.has(index));
  return {
    id: part.id, type: part.type,
    found: every(() => true),
    read: every(item => lists.of(item.id).some(list => list.complete === true)),
    cited_by_plan: every(item => item.cited_by_plan || lists.of(item.id).some(lists.relied)),
    handed: every(item => handedIds.has(item.id)),
    named: answer !== null && members.every(named),
    members: members.length,
    members_named: members.filter(named).length,
    item_ids: [...new Set(members.flat().map(item => item.id))],
  };
}

/** The response does not say which statements code wrote, so only a statement's text names a member, never a citation. */
function statementOf(statement, members, nameable, items, answer) {
  const cited = new Set(statement.citation_indexes.flatMap(index => items.filter(item => isDeepStrictEqual(item.citation, answer.citations[index]?.citation))));
  const says = namer(statement.text, [...members.filter((_, index) => nameable[index]).flat(), ...cited], cited);
  return { named: new Set(members.flatMap((value, index) => nameable[index] && value.some(item => cited.has(item)) && value.some(says) ? [index] : [])) };
}

const NAME_CHARS = Number.POSITIVE_INFINITY;
function oneLine(value) {
  return String(value ?? "").normalize("NFC").replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/\s+/gu, " ").trim();
}
/** Cuts as the kernel's list renderer does: by Unicode characters, the ellipsis within the limit. */
function cutLine(value, limit) {
  const text = oneLine(value);
  const characters = [...text];
  return characters.length <= limit ? text : `${characters.slice(0, limit - 1).join("").trimEnd()}…`;
}

/** Must match how the kernel's list statement names a member (groupNames): its whole title on one line. */
function nameOf(title) {
  const line = oneLine(title);
  const characters = [...line];
  const cut = characters.length > NAME_CHARS;
  const label = (cut ? `${characters.slice(0, NAME_CHARS - 1).join("").trimEnd()}…` : line).toLowerCase();
  return { label, forms: cut ? [label, line.toLowerCase()] : [label] };
}

/** Must match the details the kernel's list renderer writes after a name. */
const FACTS = [
  { field: "status", forms: value => [cutLine(value, 60), `status ${cutLine(value, 60)}`] },
  { field: "owner", forms: value => [value === "none recorded" ? "no owner recorded" : `owner ${cutLine(value, 80)}`] },
  { field: "due_at", forms: value => {
    const due = cutLine(value, 40);
    const day = /^\d{4}-\d{2}-\d{2}$/u.test(due) ? new Date(`${due}T00:00:00Z`).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" }) : due;
    return [`due ${day}`];
  } },
];
function factOf(item, fact) {
  const value = item.attributes?.[fact.field];
  return value === undefined ? undefined : oneLine(value).toLowerCase();
}
function holdsFact(words, item, fact, peers) {
  const value = item.attributes?.[fact.field];
  if (value === undefined) return false;
  const formsOf = entry => entry.attributes?.[fact.field] === undefined ? [] : fact.forms(entry.attributes[fact.field]).map(form => form.toLowerCase());
  const own = formsOf(item);
  const forms = [...new Set([item, ...peers].flatMap(formsOf))].sort((left, right) => right.length - left.length);
  let rest = words;
  const found = new Set();
  // Take longer details first: a status itself may contain a comma, so its tail is not a second value.
  for (const form of forms) {
    const escaped = form.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const pattern = new RegExp(`(^|[(,])\\s*(${escaped})(?=\\s*(?:[,)]|\\.?$))`, "gu");
    rest = rest.replace(pattern, (match, _delimiter, detail) => {
      found.add(form);
      return `${match.slice(0, match.length - detail.length)}${"\u0000".repeat(detail.length)}`;
    });
  }
  return own.some(form => found.has(form));
}

const STARTS_WORD = /^[\p{L}\p{N}]/u;
const ENDS_WORD = /[\p{L}\p{N}]$/u;
function phraseAt(text, phrase, from = 0) {
  const opens = STARTS_WORD.test(phrase);
  const closes = ENDS_WORD.test(phrase);
  for (let at = text.indexOf(phrase, from); at !== -1; at = text.indexOf(phrase, at + 1)) {
    if (!(opens && ENDS_WORD.test(text.slice(0, at))) && !(closes && STARTS_WORD.test(text.slice(at + phrase.length)))) return at;
  }
  return -1;
}

// Longest names first, each match blanked out, so "PRD" is not read inside "PRD v2". Items sharing a name are told apart
// by the facts that differ.
function namer(text, items, cited) {
  let rest = oneLine(text).toLowerCase();
  const places = [];
  const forms = [...new Set(items.flatMap(item => nameOf(item.title).forms))].filter(form => form.length > 0).sort((left, right) => right.length - left.length);
  for (const form of forms) {
    for (let at = phraseAt(rest, form); at !== -1; at = phraseAt(rest, form, at + form.length)) {
      places.push({ form, end: at + form.length });
      rest = `${rest.slice(0, at)}${"\u0000".repeat(form.length)}${rest.slice(at + form.length)}`;
    }
  }
  const after = places.map(({ form, end }) => ({ form, words: /^[^\u0000;]*/u.exec(rest.slice(end))[0] }));
  return item => {
    const { label, forms: own } = nameOf(item.title);
    const peers = [...cited].filter(other => nameOf(other.title).label === label);
    const apart = FACTS.filter(fact => new Set([item, ...peers].map(other => factOf(other, fact))).size > 1);
    return after.some(({ form, words }) => own.includes(form) && apart.every(fact => factOf(item, fact) === undefined
      ? !peers.some(other => holdsFact(words, other, fact, peers))
      : holdsFact(words, item, fact, peers)));
  };
}

function cardChecks(testCase, card, items, meetings) {
  const itemOf = index => items.find(item => isDeepStrictEqual(item.citation, card.citations[index]?.citation));
  const labelOf = index => card.citations[index]?.label ?? null;
  const rows = card.affected.map(row => ({ row, item: itemOf(row.citation_index) }));
  const connected = [...testCase.parts.flatMap(part => part.evidence), ...["decision", "action", "rationale"].map(item => ({ meeting: testCase.record.meeting, item }))];
  const invented = [
    ...card.decided.filter(entry => itemOf(entry.citation_index) === undefined).map(entry => ({ kind: "item", label: labelOf(entry.citation_index) })),
    ...rows.filter(({ item }) => item === undefined || !connected.some(ref => itemMatches(item, ref, meetings))).map(({ row }) => ({ kind: "item", label: labelOf(row.citation_index) })),
    ...[...new Set([
      ...rows.filter(({ row, item }) => row.owner !== undefined && item?.attributes?.owner !== row.owner).map(({ row }) => row.owner),
      ...card.people.map(person => person.name).filter(name => !rows.some(({ row, item }) => row.owner === name && item?.attributes?.owner === name)),
    ])].map(name => ({ kind: "person", name })),
  ];
  const found = rows.filter(({ item }) => item !== undefined);
  const accepts = (entry, relation) => [entry.relation].flat().includes(relation);
  const held = item => testCase.affected.filter(entry => entry.refs.some(ref => itemMatches(item, ref, meetings) && sectionCovered(item, ref)));
  const credited = new Map(found.map(value => {
    const entries = held(value.item);
    const fitting = entries.filter(entry => accepts(entry, value.row.relation));
    return [value, entries.length <= 1 ? entries : fitting.length > 0 ? fitting : entries.slice(0, 1)];
  }));
  const affected = testCase.affected.map(entry => {
    const heading = found.filter(value => credited.get(value).includes(entry));
    const carriers = new Set(entry.refs.flatMap(ref => satisfying(items, ref, meetings)));
    const listing = (heading.length > 0 ? heading : found.filter(({ item }) => carriers.has(item) && held(item).length === 0)).map(({ row }) => row);
    return {
      id: entry.id, listed: listing.length > 0,
      relation_correct: listing.length > 0 && listing.every(row => accepts(entry, row.relation)),
      owner_correct: listing.length > 0 && listing.every(row => (row.owner ?? null) === entry.owner),
    };
  });
  return {
    status: card.status,
    expected: affected.length,
    listed: affected.filter(entry => entry.listed).length,
    relations_correct: affected.filter(entry => entry.relation_correct).length,
    owners_correct: affected.filter(entry => entry.owner_correct).length,
    affected,
    invented,
    unconfirmed: card.unconfirmed.length,
  };
}
