import { createHmac, timingSafeEqual } from "node:crypto";
import { sha256Digest } from "@echo-brain/federation-protocol";
import { isApprovalOwnerTextV1, isApprovalSignalIdV1 } from "@echo-brain/organization-protocol";
import { slackApprovalActionIdV4, slackApprovalOwnerActionIdV4 } from "./slack-approval-card-v4.js";

/** The largest Slack interactivity request this boundary reads. */
const PRIVATE_SLACK_APPROVAL_INTERACTION_MAX_BODY_BYTES = 64 * 1024;
export const PRIVATE_SLACK_APPROVAL_INTERACTION_MAX_AGE_SECONDS = 5 * 60;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const USER = /^[UW][A-Z0-9]{2,255}$/;
const TEAM = /^T[A-Z0-9]{2,255}$/;
const APP = /^A[A-Z0-9]{2,255}$/;
const CHANNEL = /^[CDG][A-Z0-9]{2,255}$/;
const TS = /^[0-9]{1,16}\.[0-9]{1,9}$/;
const TRIGGER = /^[A-Za-z0-9._-]{16,512}$/;
type RecordValue = Record<string, unknown>;
declare const verified: unique symbol;
/** Request bytes whose Slack signature was checked. Only `verifyPrivateSlackApprovalRequestV1` makes one. */
type VerifiedPrivateSlackApprovalRequestV1 = Uint8Array & { readonly [verified]: true };
export class PrivateSlackApprovalInteractionError extends Error {
  constructor() {
    super("private approval Slack interaction is invalid");
    this.name = "PrivateSlackApprovalInteractionError";
  }
}
interface VerifyPrivateSlackApprovalRequestInputV1 {
  readonly raw_body: Uint8Array;
  readonly signing_secret: string;
  readonly headers: { readonly "x-slack-request-timestamp": string | undefined; readonly "x-slack-signature": string | undefined };
  readonly now_unix_seconds?: number;
}
interface PrivateSlackApprovalLookupHintsV1 {
  readonly api_app_id: string;
  readonly workspace_id: string;
  readonly slack_user_id: string;
  readonly channel_id: string;
  readonly message_ts: string;
  readonly message_app_id: string;
}
/**
 * A verified Approve or Reject. Slack approves as suggested, so a click chooses no destination: it carries the digest of the
 * one its card showed (slackApprovalDestinationSha256V4) and the owners typed on the card.
 */
export interface VerifiedSlackApprovalClickV1 {
  readonly schema_version: 4;
  readonly action: "approve" | "reject";
  readonly approval_id: string;
  readonly snapshot_sha256: `sha256:${string}`;
  /** Where the card said Approve sends every item; an approval decides only while the suggestion is still that. */
  readonly destination_sha256: `sha256:${string}`;
  readonly owners: readonly { readonly signal_id: string; readonly owner: string }[];
  readonly provider_action_key_sha256: `sha256:${string}`;
  readonly lookup: PrivateSlackApprovalLookupHintsV1;
}
function invalid(): never {
  throw new PrivateSlackApprovalInteractionError();
}
function record(value: unknown): RecordValue {
  if (value === null || typeof value !== "object" || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) invalid();
  return value as RecordValue;
}
function string(value: unknown, pattern: RegExp, maximum = 256): string {
  if (typeof value !== "string" || value.length > maximum || !pattern.test(value)) invalid();
  return value;
}
function form(body: Uint8Array): unknown {
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return invalid();
  }
  const fields = [...new URLSearchParams(source).entries()];
  if (fields.length !== 1 || fields[0]?.[0] !== "payload") invalid();
  try {
    return JSON.parse(fields[0]![1]) as unknown;
  } catch {
    return invalid();
  }
}

/** Verifies Slack's v0 HMAC over original bytes before a parser can see the payload. */
export function verifyPrivateSlackApprovalRequestV1(input: VerifyPrivateSlackApprovalRequestInputV1): VerifiedPrivateSlackApprovalRequestV1 {
  if (!(input.raw_body instanceof Uint8Array) || input.raw_body.byteLength > PRIVATE_SLACK_APPROVAL_INTERACTION_MAX_BODY_BYTES ||
      typeof input.signing_secret !== "string" || input.signing_secret.length === 0) invalid();
  const timestamp = input.headers["x-slack-request-timestamp"];
  const signature = input.headers["x-slack-signature"];
  if (typeof timestamp !== "string" || !/^[0-9]{1,12}$/.test(timestamp) || typeof signature !== "string" || !/^v0=[0-9a-f]{64}$/.test(signature)) invalid();
  const current = input.now_unix_seconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(current) || Math.abs(current - Number(timestamp)) > PRIVATE_SLACK_APPROVAL_INTERACTION_MAX_AGE_SECONDS) invalid();
  const expected = createHmac("sha256", input.signing_secret).update(`v0:${timestamp}:`).update(input.raw_body).digest("hex");
  if (!timingSafeEqual(new TextEncoder().encode(expected), new TextEncoder().encode(signature.slice(3)))) invalid();
  return input.raw_body as VerifiedPrivateSlackApprovalRequestV1;
}

/** Reads only the fields a decision needs: Slack adds fields to its own objects, so any other is ignored, never refused. */
function lookup(payload: RecordValue): PrivateSlackApprovalLookupHintsV1 {
  const user = record(payload.user), container = record(payload.container), message = record(payload.message);
  const workspace_id = string(record(payload.team).id, TEAM);
  const channel_id = string(record(payload.channel).id, CHANNEL);
  const message_ts = string(message.ts, TS, 32);
  if (payload.type !== "block_actions" || container.type !== "message" || container.channel_id !== channel_id || container.message_ts !== message_ts ||
      (user.team_id !== undefined && user.team_id !== workspace_id)) invalid();
  return Object.freeze({
    api_app_id: string(payload.api_app_id, APP), workspace_id, slack_user_id: string(user.id, USER), channel_id, message_ts,
    message_app_id: string(message.app_id, APP),
  });
}
const BUTTON_KEYS = ["schema_version", "approval_id", "snapshot_sha256", "destination_sha256"] as const;
function value(action: RecordValue): {
  readonly approval_id: string;
  readonly snapshot_sha256: `sha256:${string}`;
  readonly destination_sha256: `sha256:${string}`;
} {
  if (typeof action.value !== "string" || action.value.length > 1024) invalid();
  let parsed: unknown;
  try {
    parsed = JSON.parse(action.value);
  } catch {
    return invalid();
  }
  const button = record(parsed), keys = Object.keys(button);
  if (keys.length !== BUTTON_KEYS.length || BUTTON_KEYS.some((key) => !keys.includes(key)) || button.schema_version !== 3) invalid();
  const snapshot = string(button.snapshot_sha256, DIGEST, 80);
  const destination = string(button.destination_sha256, DIGEST, 80);
  return Object.freeze({
    approval_id: string(button.approval_id, IDENTIFIER),
    snapshot_sha256: snapshot as `sha256:${string}`,
    destination_sha256: destination as `sha256:${string}`,
  });
}
/** The owner inputs of the card's state. A reject keeps none; an approval needs no other state, since it sends every item to the suggestion. */
function state(payload: RecordValue, approval_id: string, action: "approve" | "reject") {
  const values = record(record(payload.state).values);
  const owners: { signal_id: string; owner: string }[] = [];
  for (const block of Object.values(values)) {
    const entry = record(block), keys = Object.keys(entry);
    if (keys.length !== 1) invalid();
    const key = keys[0]!;
    const control = record(entry[key]);
    const prefix = slackApprovalOwnerActionIdV4(approval_id, "");
    if (!key.startsWith(prefix)) invalid();
    const signal_id = key.slice(prefix.length);
    if (!isApprovalSignalIdV1(signal_id) || control.type !== "plain_text_input" || (control.value !== null && !isApprovalOwnerTextV1(control.value))) invalid();
    if (control.value !== null) owners.push({ signal_id, owner: control.value });
  }
  // One owner per action; the card's own blocks bound how many a click can carry.
  if (new Set(owners.map((owner) => owner.signal_id)).size !== owners.length) invalid();
  return Object.freeze({ owners: Object.freeze(action === "reject" ? [] : owners) });
}
function providerKey(input: {
  readonly lookup: PrivateSlackApprovalLookupHintsV1;
  readonly trigger_id: string;
  readonly action_ts: string;
  readonly action_id: string;
}): `sha256:${string}` {
  const { lookup } = input;
  return sha256Digest(["echo-private-slack-provider-action-key-v1", lookup.api_app_id, lookup.workspace_id, lookup.slack_user_id,
    lookup.channel_id, lookup.message_ts, input.trigger_id, input.action_ts, input.action_id].join("\0"));
}

/** Parses only V4 controls after verification. Provider fields remain lookup hints for the durable click boundary. */
export function parseVerifiedPrivateSlackApprovalInteractionV1(body: VerifiedPrivateSlackApprovalRequestV1): VerifiedSlackApprovalClickV1 {
  const payload = record(form(body));
  const hints = lookup(payload);
  const actions = payload.actions;
  if (!Array.isArray(actions) || actions.length !== 1) invalid();
  const selected = record(actions[0]);
  if (selected.type !== "button") invalid();
  const action_id = string(selected.action_id, IDENTIFIER);
  const button = value(selected);
  const action = action_id === slackApprovalActionIdV4(button.approval_id, "approve") ? "approve"
    : action_id === slackApprovalActionIdV4(button.approval_id, "reject") ? "reject" : invalid();
  return Object.freeze({
    schema_version: 4,
    action,
    ...button,
    ...state(payload, button.approval_id, action),
    provider_action_key_sha256: providerKey({ lookup: hints, trigger_id: string(payload.trigger_id, TRIGGER, 512), action_ts: string(selected.action_ts, TS, 32), action_id }),
    lookup: hints,
  });
}

/** Extracted only on the verified, request-local handler path. It is never part of a parsed click or durable record. */
export function verifiedSlackResponseUrlV1(body: VerifiedPrivateSlackApprovalRequestV1): string | undefined {
  try {
    const value = (form(body) as { readonly response_url?: unknown } | null)?.response_url;
    if (typeof value !== "string") return undefined;
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "hooks.slack.com" && url.username === "" && url.password === "" &&
      url.port === "" && url.pathname.startsWith("/actions/") && url.search === "" && url.hash === "" ? url.href : undefined;
  } catch {
    return undefined;
  }
}
