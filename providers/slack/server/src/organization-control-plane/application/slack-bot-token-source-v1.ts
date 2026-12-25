import type { OrganizationSecretStore } from "@echo-brain/organization-control-plane/application/organization-secret-store-contracts";
import { NangoClientErrorV1, type NangoConnectionClientV1, type NangoSlackConnectionV1 } from "../adapters/nango/nango-connection-client-v1.js";
import type { StoredSlackConnectionV1 } from "../persistence/sqlite-slack-active-connection-v1.js";
import { findSlackAppCredentialsByReferenceSha256V1 } from "./slack-app-credentials-v1.js";
import type { SlackConnectionHealthV1 } from "./slack-connection-health-v1.js";

const NANGO_BOT_TOKEN_CACHE_MS = 300_000;

export interface SlackBotTokenSourceV1 {
  botToken(
    connection: StoredSlackConnectionV1,
    options?: { force_refresh?: boolean },
  ): Promise<string>;
}

export type SlackBotTokenGetterV1 = (options?: {
  readonly force_refresh?: boolean;
}) => Promise<string>;

/**
 * A reconnect or rebind keeps the connection state and proves the same bot, so a cached token outlives it.
 * A Nango 404 does not tell a deleted connection from a wrong Nango key or integration.
 * The Authority never stores the bot token, and no error carries it.
 */
export function createSlackBotTokenSourceV1(input: {
  readonly secrets: OrganizationSecretStore;
  readonly nango: NangoConnectionClientV1;
  readonly health: SlackConnectionHealthV1;
  readonly now?: () => number;
}): SlackBotTokenSourceV1 {
  const now = input.now ?? Date.now;
  const cache = new Map<string, { readonly token: string; readonly expires_at_ms: number }>();
  return Object.freeze({
    async botToken(
      connection: StoredSlackConnectionV1,
      options: { force_refresh?: boolean } = {},
    ): Promise<string> {
      const forceRefresh = options.force_refresh === true;
      const cached = cache.get(connection.state_sha256);
      if (!forceRefresh && cached !== undefined && now() < cached.expires_at_ms) {
        return cached.token;
      }
      const { credentials } = findSlackAppCredentialsByReferenceSha256V1(
        input.secrets,
        connection.state.credential_reference_sha256,
      );
      if (credentials.nango_connection_id === null) {
        throw new Error("Slack app has no Nango connection");
      }
      const requestedAt = now();
      const generation = input.health.generation();
      let nango: NangoSlackConnectionV1;
      try {
        nango = await input.nango.getSlackConnection({ connection_id: credentials.nango_connection_id });
      } catch (error) {
        // Unavailable or unauthorized (the Authority's own Nango key) proves nothing about the install.
        if (error instanceof NangoClientErrorV1 && error.code === "not_found") {
          input.health.markNeedsReinstall(connection.state_sha256, generation);
        }
        throw error;
      }
      // Nango reports no bot id; the bot user stands for the bot.
      if (
        nango.team_id !== connection.connection.provider_tenant_id ||
        nango.app_id !== connection.connection.provider_app_id ||
        nango.bot_user_id !== connection.connection.provider_bot_user_id
      ) {
        input.health.markNeedsReinstall(connection.state_sha256, generation);
        throw new Error("Nango Slack connection does not match the active connection");
      }
      for (const [state, entry] of cache) {
        if (entry.expires_at_ms <= requestedAt) cache.delete(state);
      }
      cache.set(connection.state_sha256, {
        token: nango.bot_token,
        expires_at_ms: requestedAt + NANGO_BOT_TOKEN_CACHE_MS,
      });
      return nango.bot_token;
    },
  });
}

/**
 * Without rotation a bot token stays the same until a reconnect, so a re-read that returns the same one is not retried.
 * A re-read that fails is not reported: Nango being down proves nothing about the install, and the token source has
 * already marked a connection that Nango lost or that names another bot.
 */
export async function withSlackBotTokenV1<T>(
  input: {
    readonly token: SlackBotTokenGetterV1;
    readonly is_auth_failure: (error: unknown) => boolean;
    readonly on_auth_failure?: (error: unknown) => void;
    readonly needs_reinstall?: () => boolean;
  },
  operation: (token: string) => Promise<T>,
): Promise<T> {
  const first = await input.token();
  let failure: unknown;
  try {
    return await operation(first);
  } catch (error) {
    if (!input.is_auth_failure(error)) throw error;
    failure = error;
  }
  let marked = false;
  try {
    marked = input.needs_reinstall?.() === true;
  } catch {
    // Health is advisory; an unreadable mark still allows the one refresh.
  }
  if (marked) throw failure;
  let refreshed: string;
  try {
    refreshed = await input.token({ force_refresh: true });
  } catch {
    throw failure;
  }
  if (refreshed !== first) {
    try {
      return await operation(refreshed);
    } catch (error) {
      if (!input.is_auth_failure(error)) throw error;
      failure = error;
    }
  }
  try {
    input.on_auth_failure?.(failure);
  } catch {
    // Health is advisory; the caller still receives the Slack error.
  }
  throw failure;
}
