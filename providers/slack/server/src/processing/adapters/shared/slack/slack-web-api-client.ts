import { callSlackWebApiV1, SlackWebApiTransportErrorV1, slackOAuthScopesV1, type SlackWebApiAnswerV1 } from "../../../../shared/slack-web-api-v1.js";

const REQUEST_TIMEOUT_MS = 10_000;
const HISTORY_PAGE_LIMIT = 200;
const MAX_HISTORY_PAGES = 25;

type SlackApiErrorCode =
  "auth" | "rate_limited" | "transient" | "unknown_outcome" | "invalid";

export class SlackApiError extends Error {
  constructor(
    public readonly code: SlackApiErrorCode,
    message: string,
    public readonly retryable: boolean,
    public readonly retryAfterSeconds?: number,
    public readonly providerError?: string,
  ) {
    super(message);
    this.name = "SlackApiError";
  }
}

interface SlackPostMessageInput {
  channel: string;
  text: string;
  blocks?: readonly unknown[];
  /** Previews are off by default because the text comes from meetings. */
  unfurlLinks?: boolean;
  unfurlMedia?: boolean;
  /** Slack defaults this to true and never returns it, so verbatim text must send `false`. */
  mrkdwn?: boolean;
}

interface SlackUpdateMessageInput {
  channel: string;
  ts: string;
  text: string;
  blocks?: readonly unknown[];
  unfurlLinks?: boolean;
  unfurlMedia?: boolean;
  mrkdwn?: boolean;
}

interface SlackPostedMessage {
  channel: string;
  ts: string;
}

interface SlackChannelMessage {
  ts: string;
  text: string;
  bot_id: string | null;
}

interface SlackAuthIdentity {
  team_id: string;
  enterprise_id: string | null;
  user_id: string;
  bot_id: string;
  app_id: string;
}

interface SlackDirectMessage {
  channel_id: string;
  user_id: string;
}

export interface SlackWebApiClientOptions {
  fetchImpl?: typeof fetch;
}

const AUTH_ERRORS = new Set([
  "not_authed",
  "invalid_auth",
  "account_inactive",
  "token_revoked",
  "token_expired",
  "no_permission",
  "missing_scope",
  "not_allowed_token_type",
]);

const RATE_LIMIT_ERRORS = new Set(["ratelimited", "rate_limited"]);

const TRANSIENT_ERRORS = new Set([
  "service_unavailable",
  "fatal_error",
  "internal_error",
  "request_timeout",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

const SLACK_TEAM_ID_RE = /^T[A-Z0-9]{2,}$/;
const SLACK_ENTERPRISE_ID_RE = /^E[A-Z0-9]{2,}$/;
const SLACK_USER_ID_RE = /^[UW][A-Z0-9]{2,}$/;
const SLACK_BOT_ID_RE = /^B[A-Z0-9]{2,}$/;
const SLACK_APP_ID_RE = /^A[A-Z0-9]{2,}$/;
/** The bot posts, updates and reads only its own direct messages, never a channel. */
const SLACK_DM_ID_RE = /^D[A-Z0-9]{2,}$/;
const SLACK_MESSAGE_TS_RE = /^[0-9]{1,16}\.[0-9]{6}$/;
const SLACK_IDENTITY_REQUIRED_SCOPE = "users:read";
const SLACK_DIRECT_MESSAGE_OPEN_REQUIRED_SCOPE = "im:write";
const SLACK_DIRECT_MESSAGE_HISTORY_REQUIRED_SCOPE = "im:history";

function requiredSlackId(
  body: Record<string, unknown>,
  key: string,
  pattern: RegExp,
  method: string,
): string {
  const value = body[key];
  if (!isNonEmptyString(value) || !pattern.test(value)) {
    throw new SlackApiError(
      "invalid",
      `Slack ${method} returned no valid ${key}`,
      false,
    );
  }
  return value;
}

function optionalSlackId(
  body: Record<string, unknown>,
  key: string,
  pattern: RegExp,
  method: string,
): string | null {
  const value = body[key];
  if (value === undefined || value === null) return null;
  if (!isNonEmptyString(value) || !pattern.test(value)) {
    throw new SlackApiError(
      "invalid",
      `Slack ${method} returned an invalid ${key}`,
      false,
    );
  }
  return value;
}

function requireSlackScopeEvidence(
  header: string | null,
  requiredScope: string,
  method: string,
): void {
  if (header === null) {
    throw new SlackApiError(
      "invalid",
      `Slack ${method} returned no OAuth scope evidence`,
      false,
    );
  }
  const scopes = slackOAuthScopesV1(header);
  if (scopes === undefined) {
    throw new SlackApiError(
      "invalid",
      `Slack ${method} returned invalid OAuth scope evidence`,
      false,
    );
  }
  if (!scopes.includes(requiredScope)) {
    throw new SlackApiError(
      "auth",
      `Slack ${method} did not prove the required ${requiredScope} scope`,
      false,
    );
  }
}

export class SlackWebApiClient {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly token: string,
    options: SlackWebApiClientOptions = {},
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** `auth.test` does not reliably return `app_id`, so `bots.info` proves the authenticated bot's app. */
  async authIdentity(signal?: AbortSignal): Promise<SlackAuthIdentity> {
    const body = await this.call("auth.test", {}, {
      signal,
      requiredScope: SLACK_IDENTITY_REQUIRED_SCOPE,
    });
    const teamId = requiredSlackId(
      body,
      "team_id",
      SLACK_TEAM_ID_RE,
      "auth.test",
    );
    const enterpriseId = optionalSlackId(
      body,
      "enterprise_id",
      SLACK_ENTERPRISE_ID_RE,
      "auth.test",
    );
    const userId = requiredSlackId(
      body,
      "user_id",
      SLACK_USER_ID_RE,
      "auth.test",
    );
    const botId = requiredSlackId(
      body,
      "bot_id",
      SLACK_BOT_ID_RE,
      "auth.test",
    );
    const authAppId = optionalSlackId(
      body,
      "app_id",
      SLACK_APP_ID_RE,
      "auth.test",
    );
    // Slack documents bots.info as GET: it can ignore `bot` in a JSON body and answer ok without that bot's identity.
    const botBody = await this.call(
      "bots.info",
      { bot: botId },
      { signal, method: "GET" },
    );
    const bot = botBody["bot"];
    if (!isPlainObject(bot)) {
      throw new SlackApiError(
        "invalid",
        "Slack bots.info returned no bot identity",
        false,
      );
    }
    const observedBotId = requiredSlackId(
      bot,
      "id",
      SLACK_BOT_ID_RE,
      "bots.info",
    );
    const observedUserId = requiredSlackId(
      bot,
      "user_id",
      SLACK_USER_ID_RE,
      "bots.info",
    );
    const appId = requiredSlackId(
      bot,
      "app_id",
      SLACK_APP_ID_RE,
      "bots.info",
    );
    if (bot["deleted"] !== false) {
      throw new SlackApiError(
        bot["deleted"] === true ? "auth" : "invalid",
        "Slack bots.info returned a deleted bot or invalid deletion state",
        false,
      );
    }
    if (
      observedBotId !== botId ||
      observedUserId !== userId ||
      (authAppId !== null && authAppId !== appId)
    ) {
      throw new SlackApiError(
        "auth",
        "Slack bots.info identity does not match auth.test",
        false,
      );
    }
    return {
      team_id: teamId,
      enterprise_id: enterpriseId,
      user_id: userId,
      bot_id: botId,
      app_id: appId,
    };
  }

  async openDirectMessage(
    userId: string,
    signal?: AbortSignal,
  ): Promise<SlackDirectMessage> {
    if (!SLACK_USER_ID_RE.test(userId)) {
      throw new SlackApiError(
        "invalid",
        "Slack conversations.open requires one canonical user ID",
        false,
      );
    }
    const body = await this.call(
      "conversations.open",
      { users: userId, return_im: true },
      { signal, requiredScope: SLACK_DIRECT_MESSAGE_OPEN_REQUIRED_SCOPE },
    );
    const channel = body["channel"];
    if (!isPlainObject(channel)) {
      throw new SlackApiError(
        "invalid",
        "Slack conversations.open returned no direct-message identity",
        false,
      );
    }
    const channelId = requiredSlackId(
      channel,
      "id",
      SLACK_DM_ID_RE,
      "conversations.open",
    );
    if (channel["is_im"] !== true) {
      throw new SlackApiError(
        "invalid",
        "Slack conversations.open did not prove a one-person direct message",
        false,
      );
    }
    const responseUserId = requiredSlackId(
      channel,
      "user",
      SLACK_USER_ID_RE,
      "conversations.open",
    );
    if (responseUserId !== userId) {
      throw new SlackApiError(
        "invalid",
        "Slack conversations.open returned a different direct-message user",
        false,
      );
    }
    return { channel_id: channelId, user_id: responseUserId };
  }

  async postMessage(
    input: SlackPostMessageInput,
    signal?: AbortSignal,
  ): Promise<SlackPostedMessage> {
    if (!SLACK_DM_ID_RE.test(input.channel)) {
      throw new SlackApiError(
        "invalid",
        "Slack chat.postMessage requires a canonical conversation ID",
        false,
      );
    }
    // After a transport failure Slack may still have accepted the message: callers must treat posting as at-least-once.
    const body = await this.call(
      "chat.postMessage",
      {
        channel: input.channel,
        text: input.text,
        unfurl_links: input.unfurlLinks ?? false,
        unfurl_media: input.unfurlMedia ?? false,
        ...(input.mrkdwn === undefined ? {} : { mrkdwn: input.mrkdwn }),
        ...(input.blocks === undefined ? {} : { blocks: input.blocks }),
      },
      { signal, unknownOutcomeOnTransportFailure: true },
    );
    const channel = body["channel"];
    const ts = body["ts"];
    if (!isNonEmptyString(channel) || !isNonEmptyString(ts)) {
      throw new SlackApiError(
        "unknown_outcome",
        "Slack accepted the message but returned no channel/ts identity",
        true,
      );
    }
    // Slack's echoed `message` can be absent, stale or shaped differently from the stored card, so it proves nothing.
    if (
      channel !== input.channel ||
      !SLACK_DM_ID_RE.test(channel) ||
      !SLACK_MESSAGE_TS_RE.test(ts)
    ) {
      throw new SlackApiError(
        "unknown_outcome",
        "Slack did not return the exact posted message identity",
        true,
      );
    }
    return { channel, ts };
  }

  /** A transport failure can hide a committed update, so every retry must send the same replacement payload. */
  async updateMessage(
    input: SlackUpdateMessageInput,
    signal?: AbortSignal,
  ): Promise<SlackPostedMessage> {
    if (!SLACK_DM_ID_RE.test(input.channel)) {
      throw new SlackApiError(
        "invalid",
        "Slack chat.update requires a canonical conversation ID",
        false,
      );
    }
    if (!SLACK_MESSAGE_TS_RE.test(input.ts)) {
      throw new SlackApiError(
        "invalid",
        "Slack chat.update requires a canonical message timestamp",
        false,
      );
    }
    const body = await this.call(
      "chat.update",
      {
        channel: input.channel,
        ts: input.ts,
        text: input.text,
        unfurl_links: input.unfurlLinks ?? false,
        unfurl_media: input.unfurlMedia ?? false,
        ...(input.mrkdwn === undefined ? {} : { mrkdwn: input.mrkdwn }),
        ...(input.blocks === undefined ? {} : { blocks: input.blocks }),
      },
      { signal, unknownOutcomeOnTransportFailure: true },
    );
    const channel = body["channel"];
    const ts = body["ts"];
    if (!isNonEmptyString(channel) || !isNonEmptyString(ts)) {
      throw new SlackApiError(
        "unknown_outcome",
        "Slack accepted the update but returned no channel/ts identity",
        true,
      );
    }
    if (
      channel !== input.channel ||
      ts !== input.ts ||
      !SLACK_DM_ID_RE.test(channel) ||
      !SLACK_MESSAGE_TS_RE.test(ts)
    ) {
      throw new SlackApiError(
        "unknown_outcome",
        "Slack did not return the exact updated message identity",
        true,
      );
    }
    return { channel, ts };
  }

  /** Fails closed: a malformed page, looping cursor or exhausted page budget does not prove that a post is absent. */
  async channelHistory(
    input: {
      readonly channel: string;
      readonly oldest: string;
      readonly latest: string;
    },
    signal?: AbortSignal,
  ): Promise<readonly SlackChannelMessage[]> {
    if (
      !SLACK_DM_ID_RE.test(input.channel) ||
      !SLACK_MESSAGE_TS_RE.test(input.oldest) ||
      !SLACK_MESSAGE_TS_RE.test(input.latest)
    ) {
      throw new SlackApiError(
        "invalid",
        "Slack conversations.history requires canonical channel history bounds",
        false,
      );
    }
    const timestampMicros = (value: string): bigint => {
      const [seconds, micros] = value.split(".") as [string, string];
      return BigInt(seconds) * 1_000_000n + BigInt(micros);
    };
    const oldestMicros = timestampMicros(input.oldest);
    const latestMicros = timestampMicros(input.latest);
    if (oldestMicros > latestMicros) {
      throw new SlackApiError(
        "invalid",
        "Slack conversations.history bounds are reversed",
        false,
      );
    }
    const messages: SlackChannelMessage[] = [];
    const seenCursors = new Set<string>();
    const seenTimestamps = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_HISTORY_PAGES; page += 1) {
      const body = await this.call(
        "conversations.history",
        {
          channel: input.channel,
          oldest: input.oldest,
          latest: input.latest,
          inclusive: true,
          limit: HISTORY_PAGE_LIMIT,
          ...(cursor === undefined ? {} : { cursor }),
        },
        {
          signal,
          method: "GET",
          requiredScope: SLACK_DIRECT_MESSAGE_HISTORY_REQUIRED_SCOPE,
        },
      );
      const pageMessages = body["messages"];
      const hasMore = body["has_more"];
      const metadata = body["response_metadata"];
      if (
        !Array.isArray(pageMessages) ||
        typeof hasMore !== "boolean" ||
        !isPlainObject(metadata)
      ) {
        throw new SlackApiError(
          "invalid",
          "Slack conversations.history returned incomplete recovery evidence",
          false,
        );
      }
      const nextCursor = metadata["next_cursor"];
      if (nextCursor !== undefined && typeof nextCursor !== "string") {
        throw new SlackApiError(
          "invalid",
          "Slack conversations.history returned malformed pagination evidence",
          false,
        );
      }
      for (const message of pageMessages) {
        if (!isPlainObject(message)) {
          throw new SlackApiError(
            "invalid",
            "Slack conversations.history returned malformed message evidence",
            false,
          );
        }
        const ts = message["ts"];
        const text = message["text"];
        const botId = message["bot_id"];
        if (
          !isNonEmptyString(ts) ||
          !SLACK_MESSAGE_TS_RE.test(ts) ||
          timestampMicros(ts) < oldestMicros ||
          timestampMicros(ts) > latestMicros ||
          typeof text !== "string" ||
          (botId !== undefined && (!isNonEmptyString(botId) || !SLACK_BOT_ID_RE.test(botId))) ||
          seenTimestamps.has(ts)
        ) {
          throw new SlackApiError(
            "invalid",
            "Slack conversations.history returned malformed message evidence",
            false,
          );
        }
        seenTimestamps.add(ts);
        messages.push({ ts, text, bot_id: botId ?? null });
      }
      const normalizedCursor = isNonEmptyString(nextCursor) ? nextCursor : undefined;
      if (!hasMore && normalizedCursor === undefined) return messages;
      if (normalizedCursor === undefined || seenCursors.has(normalizedCursor)) {
        throw new SlackApiError(
          "invalid",
          "Slack conversations.history pagination is incomplete",
          false,
        );
      }
      seenCursors.add(normalizedCursor);
      cursor = normalizedCursor;
    }
    throw new SlackApiError(
      "invalid",
      "Slack conversations.history exceeded the supported page budget",
      false,
    );
  }

  private async call(
    method: string,
    parameters: Record<string, unknown>,
    options: {
      signal?: AbortSignal | undefined;
      method?: "GET" | "POST";
      unknownOutcomeOnTransportFailure?: boolean;
      requiredScope?: string;
    },
  ): Promise<Record<string, unknown>> {
    const transportFailureCode: SlackApiErrorCode =
      options.unknownOutcomeOnTransportFailure === true
        ? "unknown_outcome"
        : "transient";
    const responseFailureCode: SlackApiErrorCode =
      options.unknownOutcomeOnTransportFailure === true
        ? "unknown_outcome"
        : "invalid";
    let answer: SlackWebApiAnswerV1;
    try {
      answer = await callSlackWebApiV1({
        token: this.token,
        method,
        parameters,
        encoding: options.method === "GET" ? "query" : "json",
        timeout_ms: REQUEST_TIMEOUT_MS,
        fetch: this.fetchImpl,
        signal: options.signal,
      });
    } catch (error) {
      if (!(error instanceof SlackWebApiTransportErrorV1)) throw error;
      if (error.stage === "request") {
        throw new SlackApiError(
          transportFailureCode,
          `Slack ${method} transport failed: ${error.message}`,
          true,
        );
      }
      const oversized = error.code === "oversized";
      const code = oversized ? responseFailureCode : transportFailureCode;
      throw new SlackApiError(
        code,
        `Slack ${method} returned an ${oversized ? "oversized" : "unreadable"} body`,
        code !== "invalid",
      );
    }
    switch (answer.kind) {
      case "http_error": {
        if (answer.status === 429) {
          const retryAfter = Number(answer.headers.get("retry-after"));
          throw new SlackApiError(
            "rate_limited",
            `Slack ${method} is rate limited`,
            true,
            Number.isFinite(retryAfter) && retryAfter > 0
              ? retryAfter
              : undefined,
          );
        }
        throw answer.status >= 500
          ? new SlackApiError(
              transportFailureCode,
              `Slack ${method} failed with HTTP ${answer.status}`,
              true,
            )
          : new SlackApiError(
              "invalid",
              `Slack ${method} failed with HTTP ${answer.status}`,
              false,
            );
      }
      case "empty":
        throw new SlackApiError(
          transportFailureCode,
          `Slack ${method} returned an unreadable body`,
          true,
        );
      case "not_object":
        throw new SlackApiError(
          responseFailureCode,
          `Slack ${method} returned an unexpected body`,
          responseFailureCode === "unknown_outcome",
        );
      case "slack_error": {
        const error = isNonEmptyString(answer.error)
          ? answer.error
          : "unknown_error";
        const [code, retryable]: [SlackApiErrorCode, boolean] =
          AUTH_ERRORS.has(error) ? ["auth", false]
          : RATE_LIMIT_ERRORS.has(error) ? ["rate_limited", true]
          : TRANSIENT_ERRORS.has(error) ? [transportFailureCode, true]
          : ["invalid", false];
        throw new SlackApiError(
          code,
          `Slack ${method} failed: ${error}`,
          retryable,
          undefined,
          error,
        );
      }
      case "ok":
        if (options.requiredScope !== undefined) {
          requireSlackScopeEvidence(
            answer.headers.get("x-oauth-scopes"),
            options.requiredScope,
            method,
          );
        }
        return answer.body;
    }
  }
}
