import { createHash } from "node:crypto";
import { canonicalSha256, sha256Digest } from "@echo-brain/federation-protocol";
import { validatePersonFollowUpEvidenceV1 } from "@echo-brain/organization-api";
import { createAgenticAskV5 } from "@echo-brain/organization-authority-kernel/answer-composition/agentic-ask-v1";
import { FOLLOW_UPS_SOURCE_DESCRIPTOR_V1, followUpDeskFieldsV1 } from "@echo-brain/organization-authority-kernel/shared/follow-up-evidence-v1";

const RESEARCH_PROMPT = "You are Echo's research agent";
const WRITER_PROMPT = "You write Echo's final answer";
const TICKETS_SOURCE = Object.freeze({
  source_id: "jira", kind: "ticket", selector: "tickets", description: "Jira issues the asker can read through their own connection.", metadata_only_list: true, tool_id: "jira",
});

const digest = (value) => createHash("sha256").update(value).digest("hex");
const fields = (item, names) => Object.fromEntries(names.filter((name) => Object.hasOwn(item, name)).map((name) => [name, item[name]]));

function deskItem(fixture, caseId, index, item) {
  const key = `${caseId}:${index}`;
  const id = `${fixture}-${digest(key).slice(0, 24)}`;
  const receipt_sha256 = canonicalSha256({ fixture: `ask-${fixture}-release`, key });
  if (item.kind === "follow_up") {
    const evidence = validatePersonFollowUpEvidenceV1({
      item_id: `itm_${digest(key).slice(0, 24)}`, kind: item.on, title: item.title, owner: item.owner, status: item.status,
      ...fields(item, ["created_at", "sent_at", "reassigned_at", "due_at", "expected"]),
      ...(item.decision === undefined ? {} : { decision: { ...item.decision, ref: `meeting:${canonicalSha256({ fixture: `ask-${fixture}-decision`, key })}` } }),
    });
    return Object.freeze({ id, ...followUpDeskFieldsV1(evidence), visibility: "team", receipt_sha256 });
  }
  if (item.kind === "decision") {
    return Object.freeze({
      id, kind: "decision", label: item.label, text: item.text, visibility: "team", occurred_at: item.occurred_at, receipt_sha256,
      citation: Object.freeze({ kind: "approved_record", atom_id: canonicalSha256({ fixture: `ask-${fixture}-atom`, key }), record_sha256: canonicalSha256({ fixture: `ask-${fixture}-record`, key }), policy_id: "project-members-readable-person-v1" }),
    });
  }
  return Object.freeze({
    id, kind: "ticket", label: `${item.key}: ${item.title}`, text: item.text, visibility: "only_me",
    attributes: Object.freeze({ status: item.status, owner: item.owner, ...(item.priority === undefined ? {} : { priority: item.priority }) }),
    occurred_at: item.created ?? "2026-10-19", date_kind: "created", receipt_sha256,
    citation: Object.freeze({ kind: "ticket", tool_id: "jira", external_scope_id: "synthetic-cloud", ticket_id: item.key.replace(/\D/gu, ""), permalink: `https://synthetic.example.test/browse/${item.key}`, text_sha256: sha256Digest(item.text) }),
  });
}

export const caseItems = (fixture, caseDefinition) => caseDefinition.items.map((item, index) => deskItem(fixture, caseDefinition.id, index, item));

function listRow(item) {
  const { text: _text, ...row } = item;
  return Object.freeze({ ...row, ...(item.citation.text_sha256 === undefined ? {} : { citation: Object.freeze({ ...item.citation, text_sha256: sha256Digest("") }) }) });
}

function caseDesk(items, askedAt, listed = []) {
  const result = (values) => Object.freeze({ items: Object.freeze(values), truncated: false, receipt_digests: Object.freeze(values.map((value) => value.receipt_sha256)) });
  const listedIds = new Set(listed.map((item) => item.id));
  const rows = Object.freeze(listed.map(listRow));
  return Object.freeze({
    scope: Object.freeze({ kind: "global" }),
    live_sources: Object.freeze([TICKETS_SOURCE, FOLLOW_UPS_SOURCE_DESCRIPTOR_V1]),
    async search() { return result(items.filter((item) => !listedIds.has(item.id))); },
    async open(input) { return result(items.filter((item) => item.id === input.item)); },
    async list() { return result(rows); },
    async revalidate() { return Object.freeze({ checked_at: askedAt }); },
  });
}

export function researchStep(caseDefinition, round) {
  const { steps } = caseDefinition.research;
  if (steps !== undefined) {
    const step = steps[Math.min(round, steps.length) - 1];
    const needs = step.needs.map((need, n) => ({ ...(round === 1 ? {} : { id: `N${n + 1}` }), need: caseDefinition.research.needs[n],
      ...(need.kind === undefined ? {} : { kind: need.kind }), status: need.status, evidence: need.evidence }));
    return { parts: [{ question: caseDefinition.question, needs, notes: "" }], actions: step.actions };
  }
  const ids = Array.from({ length: caseDefinition.items.length }, (_, index) => `E${index + 1}`);
  const need = (status) => ({ ...(round === 1 ? {} : { id: "N1" }), need: caseDefinition.research.need, kind: "content", status, evidence: status === "found" ? ids : [] });
  const part = (status, notes) => [{ question: caseDefinition.question, needs: [need(status)], notes }];
  if (round === 1) return { parts: part("open", ""), actions: [{ tool: "search", args: { query: caseDefinition.research.query } }] };
  if (round === 2) return { parts: part("open", `${ids.join(", ")} match.`), actions: ids.map((id) => ({ tool: "open", args: { id } })) };
  return { parts: part("found", `${ids.join(", ")} read in full.`), actions: [{ tool: "finish", args: {} }] };
}

export function scriptedModel(caseDefinition, writer, refusal) {
  let round = 0;
  const model = Object.freeze({
    async generate(input) { return (await this.generate_with_observation(input)).value; },
    async generate_with_observation(input) {
      if (input.system_prompt.startsWith(RESEARCH_PROMPT)) {
        round += 1;
        return { value: researchStep(caseDefinition, round), finish_reason: "stop", usage: null, provider_latency_ms: null };
      }
      if (!input.system_prompt.startsWith(WRITER_PROMPT)) throw new Error(refusal);
      return writer(input);
    },
  });
  return Object.freeze({ model, rounds: () => round });
}

export function caseAsk(items, document, askedAt, model, generation, followUps, hooks = {}) {
  return createAgenticAskV5({
    desk: caseDesk(items, askedAt, hooks.listed), model, generation, audit: { append: (entry) => { hooks.on_audit?.(entry); } },
    asker: { display_name: document.asker }, time_context: { now: askedAt, time_zone: document.time_zone },
    today: () => document.today, wall_ms: () => Date.parse(askedAt),
    ...(followUps === undefined ? {} : { follow_ups: followUps }),
  });
}
