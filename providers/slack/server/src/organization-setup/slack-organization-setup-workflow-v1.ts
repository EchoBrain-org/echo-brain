import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { OrganizationToolSetupStatusV4 } from "@echo-brain/organization-api";
import type { PersonAccessAuthorization } from "@echo-brain/organization-authority-kernel/application/ports/person-access-authorization";
import { AuthorityOperationError } from "@echo-brain/organization-authority-kernel/domain/errors";
import type { OrganizationSecretStore } from "@echo-brain/organization-control-plane/application/organization-secret-store-contracts";
import {
  validateOrganizationSlackInstallAttemptRequestV1,
  validateOrganizationSlackInstallBeginRequestV1,
  validateOrganizationSlackInstallBeginResponseV1,
  validateOrganizationSlackInstallStatusResponseV1,
  validateOrganizationSlackSetupRequestV1,
  validateOrganizationSlackSetupResponseV1,
  type OrganizationSlackInstallBeginResponseV1,
  type OrganizationSlackInstallFailureReasonV1,
  type OrganizationSlackInstallResultV1,
  type OrganizationSlackInstallStatusResponseV1,
  type OrganizationSlackSetupResponseV1,
} from "@echo-brain/provider-slack-client/organization-api/organization-slack-setup-v1";
import { NangoClientErrorV1, type NangoConnectionClientV1, type NangoSlackConnectionV1 } from "../organization-control-plane/adapters/nango/nango-connection-client-v1.js";
import { buildEchoSlackAppManifestV1, SlackAppManifestProviderErrorV1, type SlackAppManifestProviderV1 } from "../organization-control-plane/adapters/slack/slack-app-manifest-provider-v1.js";
import { SlackIdentityProviderErrorV1 } from "../organization-control-plane/adapters/slack/slack-web-identity-provider-v1.js";
import { findPendingSlackAppCredentialsV1, findSlackAppCredentialsByReferenceSha256V1, serializeSlackAppCredentialsV1, SLACK_APP_CREDENTIALS_KIND_V1, type FoundSlackAppCredentialsV1 } from "../organization-control-plane/application/slack-app-credentials-v1.js";
import type { SlackConnectionHealthV1 } from "../organization-control-plane/application/slack-connection-health-v1.js";
import { SLACK_PRIVATE_APP_BOT_SCOPES_V1 } from "../organization-control-plane/application/slack-integration-contracts.js";
import { readActiveSlackConnectionV1 } from "../organization-control-plane/persistence/sqlite-slack-active-connection-v1.js";
import { activateNangoSlackConnectionV1, rebindNangoSlackConnectionV1, SlackConnectionConflictError, SlackConnectionRefusedErrorV1, type SlackConnectionVerifierV1 } from "../organization-control-plane/persistence/sqlite-slack-nango-connection-coordinator-v1.js";
import { samePersonSession } from "../person-identity/slack-person-identity-link-workflow-v1.js";

const ATTEMPT_LIFETIME_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 50;
const IN_PROGRESS = "Slack setup is in progress";

export interface SlackOrganizationSetupOptionsV1 {
  readonly authority_url: string;
  readonly nango: { readonly client: NangoConnectionClientV1; readonly callback_url: string };
  readonly manifest_provider: SlackAppManifestProviderV1;
}

interface SlackOrganizationSetupWorkflowOptionsV1 extends SlackOrganizationSetupOptionsV1 {
  readonly health: SlackConnectionHealthV1;
  readonly database: Database.Database;
  readonly secrets: OrganizationSecretStore;
  readonly authority_id: string;
  readonly organization_id: string;
  readonly state_lineage_id: string;
  readonly authentication: { authenticateAccess(input: { readonly access_token: string }): PersonAccessAuthorization };
  readonly verifier: SlackConnectionVerifierV1;
  readonly now?: () => string;
  readonly new_connection_id?: () => string;
}

type InstallState = Pick<OrganizationSlackInstallStatusResponseV1, "attempt_id" | "status" | "failure_reason" | "result">;

interface InstallAttempt extends InstallState {
  readonly request_id: string;
  readonly session: PersonAccessAuthorization;
  /** Held only while pending: settling drops the client and signing secrets. */
  credential: FoundSlackAppCredentialsV1 | null;
  readonly reconnect: { readonly connection_id: string; readonly state_sha256: `sha256:${string}` } | null;
  /** Set when Nango no longer had the active connection's Nango connection at begin. */
  readonly rebind: { readonly nango_connection_id: string; readonly state_sha256: `sha256:${string}` } | null;
  readonly connect_link: string;
  readonly expires_at: string;
}

/**
 * A reconnect keeps its connection id, so only this attempt's tag on that connection shows it finished: Slack may
 * return the same bot token, and Nango's top-level timestamp is no completion signal.
 */
async function finishedNangoConnectionV1(
  nango: NangoConnectionClientV1,
  attempt: Pick<InstallAttempt, "attempt_id" | "reconnect">,
): Promise<NangoSlackConnectionV1 | undefined> {
  if (attempt.reconnect !== null) {
    const connection = await nango.getSlackConnection({ connection_id: attempt.reconnect.connection_id });
    return connection.tags.echo_attempt_id === attempt.attempt_id ? connection : undefined;
  }
  const connectionId = await nango.findConnectionIdByTag({ key: "echo_attempt_id", value: attempt.attempt_id });
  return connectionId === undefined ? undefined : nango.getSlackConnection({ connection_id: connectionId });
}

function tagsMatch(connection: NangoSlackConnectionV1, attempt: InstallAttempt, organizationId: string): boolean {
  const { tags } = connection;
  return tags.echo_organization_id === organizationId &&
    tags.echo_attempt_id === attempt.attempt_id &&
    tags.echo_membership_id === attempt.session.membership_id;
}

/** A 404 is read as a lost connection, though a wrong Nango key or integration answers 404 too. */
async function missingNangoConnectionV1(nango: NangoConnectionClientV1, connectionId: string): Promise<boolean> {
  try {
    await nango.getSlackConnection({ connection_id: connectionId });
    return false;
  } catch (error) {
    if (error instanceof NangoClientErrorV1 && error.code === "not_found") return true;
    throw error;
  }
}

function failureReason(error: unknown): OrganizationSlackInstallFailureReasonV1 {
  if (error instanceof SlackConnectionRefusedErrorV1) return error.reason;
  if ((error instanceof NangoClientErrorV1 && error.code === "unauthorized") || error instanceof SlackAppManifestProviderErrorV1 ||
    (error instanceof SlackIdentityProviderErrorV1 && error.code === "unauthorized")) {
    return "provider_rejected";
  }
  return "provider_unavailable";
}

function disconnectsBoundConnection(reason: OrganizationSlackInstallFailureReasonV1): boolean {
  return reason === "attempt_mismatch" || reason === "app_mismatch" ||
    reason === "identity_mismatch" || reason === "workspace_mismatch";
}

function unavailable(): AuthorityOperationError {
  return new AuthorityOperationError("unavailable", "Slack setup is unavailable");
}

/** Fixed messages only: Slack's errors may carry the configuration token. */
function setupError(error: unknown): AuthorityOperationError {
  if (error instanceof AuthorityOperationError) return error;
  if (error instanceof SlackAppManifestProviderErrorV1 && error.code === "invalid_token") {
    return new AuthorityOperationError("invalid_request", "Slack setup token is invalid");
  }
  if (error instanceof SlackAppManifestProviderErrorV1 && error.code === "invalid_manifest") {
    return new AuthorityOperationError("invalid_output", "Slack rejected the ECHO app recipe");
  }
  return unavailable();
}

function setupResponse(appId: string, setup: "app_created" | "connected"): OrganizationSlackSetupResponseV1 {
  return validateOrganizationSlackSetupResponseV1({ schema_version: 1, kind: "echo-organization-slack-setup-v1", app_id: appId, organization_setup: setup });
}

function statusResponse(state: InstallState): OrganizationSlackInstallStatusResponseV1 {
  return validateOrganizationSlackInstallStatusResponseV1({
    schema_version: 1, kind: "echo-organization-slack-install-status-v1", attempt_id: state.attempt_id, status: state.status,
    failure_reason: state.failure_reason, result: state.result,
  });
}

/** Install attempts live only in process memory, so one that is not found reads as expired. */
export class SlackOrganizationSetupWorkflowV1 {
  private readonly attempts = new Map<string, InstallAttempt>();
  private readonly manifest: Readonly<Record<string, unknown>>;
  /** One setup, credential change, install begin or install check at a time. */
  private busy = false;
  private checking: string | null = null;

  constructor(private readonly options: SlackOrganizationSetupWorkflowOptionsV1) {
    this.manifest = buildEchoSlackAppManifestV1({ authority_url: options.authority_url, nango_callback_url: options.nango.callback_url });
  }

  async setup(input: unknown, accessToken: string): Promise<OrganizationSlackSetupResponseV1> {
    this.owner(accessToken);
    const request = this.request(() => validateOrganizationSlackSetupRequestV1(input), "Slack setup request is invalid");
    return this.exclusive(async () => {
      try {
        if (request.existing_app !== undefined) {
          this.requireNoActiveConnection();
          const pending = findPendingSlackAppCredentialsV1(this.options.secrets);
          const replacement = serializeSlackAppCredentialsV1({ kind: SLACK_APP_CREDENTIALS_KIND_V1,
            ...request.existing_app, nango_connection_id: null });
          await this.options.manifest_provider.updateApp({ configuration_token: request.configuration_token,
            app_id: request.existing_app.app_id, manifest: this.manifest });
          this.owner(accessToken);
          this.requireNoActiveConnection();
          const current = findPendingSlackAppCredentialsV1(this.options.secrets);
          if (pending === undefined ? current !== undefined : current?.reference.secret_handle_id !== pending.reference.secret_handle_id || !this.credentialIsCurrent(pending)) {
            throw new AuthorityOperationError("conflict", "Slack setup changed; start setup again");
          }
          try {
            if (pending === undefined) this.options.secrets.create(replacement);
            else this.options.secrets.replace(pending.reference, replacement);
          } finally {
            // The store can fail before or after its atomic rename: retire only attempts whose credential changed.
            for (const attempt of this.attempts.values()) {
              if (attempt.status === "pending" && attempt.credential !== null && !this.credentialIsCurrent(attempt.credential)) this.settle(attempt, "cancelled");
            }
          }
          return setupResponse(request.existing_app.app_id, "app_created");
        }
        const active = this.activeNangoBundle();
        const target = active ?? findPendingSlackAppCredentialsV1(this.options.secrets);
        if (target !== undefined) {
          await this.options.manifest_provider.updateApp({ configuration_token: request.configuration_token,
            app_id: target.credentials.app_id, manifest: this.manifest });
          return setupResponse(target.credentials.app_id, active === undefined ? "app_created" : "connected");
        }
        const created = await this.options.manifest_provider.createApp({ configuration_token: request.configuration_token, manifest: this.manifest });
        this.options.secrets.create(serializeSlackAppCredentialsV1({ kind: SLACK_APP_CREDENTIALS_KIND_V1, app_id: created.app_id,
          client_id: created.client_id, client_secret: created.client_secret, signing_secret: created.signing_secret, nango_connection_id: null }));
        return setupResponse(created.app_id, "app_created");
      } catch (error) {
        throw setupError(error);
      }
    });
  }

  async beginInstall(input: unknown, accessToken: string): Promise<OrganizationSlackInstallBeginResponseV1> {
    const session = this.owner(accessToken);
    const request = this.request(() => validateOrganizationSlackInstallBeginRequestV1(input), "Slack install request is invalid");
    return this.exclusive(async () => {
      const now = this.now();
      this.expireAndTrim(now);
      const existing = this.pendingAttempt();
      if (existing !== undefined) {
        if (!samePersonSession(existing.session, session)) throw new AuthorityOperationError("conflict", IN_PROGRESS);
        if (existing.request_id === request.request_id) return this.beginResponse(existing);
        this.settle(existing, "cancelled");
      }
      if (this.attempts.size >= MAX_ATTEMPTS) throw unavailable();
      const credential = this.installCredential();
      const attemptId = `ssi_${randomUUID()}`;
      const tags = Object.freeze({ echo_organization_id: this.options.organization_id, echo_membership_id: session.membership_id, echo_attempt_id: attemptId });
      const client = { client_id: credential.credentials.client_id, client_secret: credential.credentials.client_secret, scopes: SLACK_PRIVATE_APP_BOT_SCOPES_V1 };
      const nango = this.options.nango.client;
      const connectionId = credential.credentials.nango_connection_id;
      let reconnect: InstallAttempt["reconnect"] = null;
      let rebind: InstallAttempt["rebind"] = null;
      let opened: { connect_link: string };
      if (connectionId === null) {
        opened = await nango.createConnectSession({ tags, ...client });
      } else {
        // Only the active connection's bundle names a Nango connection.
        const stateSha256 = readActiveSlackConnectionV1(this.options.database)!.state_sha256;
        if (await missingNangoConnectionV1(nango, connectionId)) {
          opened = await nango.createConnectSession({ tags, ...client });
          rebind = Object.freeze({ nango_connection_id: connectionId, state_sha256: stateSha256 });
        } else {
          opened = await nango.createReconnectSession({ connection_id: connectionId, tags, ...client });
          reconnect = Object.freeze({ connection_id: connectionId, state_sha256: stateSha256 });
        }
      }
      const attempt: InstallAttempt = { attempt_id: attemptId, request_id: request.request_id, session, credential, reconnect, rebind,
        connect_link: opened.connect_link,
        expires_at: new Date(Date.parse(now) + ATTEMPT_LIFETIME_MS).toISOString(),
        status: "pending", failure_reason: null, result: null };
      const response = this.beginResponse(attempt);
      this.attempts.set(attemptId, attempt);
      return response;
    });
  }

  async installStatus(input: unknown, accessToken: string): Promise<OrganizationSlackInstallStatusResponseV1> {
    const attempt = this.ownedAttempt(input, this.owner(accessToken));
    if (typeof attempt === "string") return this.expired(attempt);
    if (attempt.status === "pending" && attempt.credential !== null && !this.credentialIsCurrent(attempt.credential)) this.settle(attempt, "cancelled");
    // A concurrent check or setup decides first; the client polls again.
    if (attempt.status !== "pending" || attempt.credential === null || this.busy) return statusResponse(attempt);
    const credential = attempt.credential;
    this.busy = true;
    this.checking = attempt.attempt_id;
    try {
      let connection: NangoSlackConnectionV1 | undefined;
      try {
        connection = await finishedNangoConnectionV1(this.options.nango.client, attempt);
      } catch (error) {
        // Nango being unavailable is not an outcome: the attempt stays pending until it expires.
        if (error instanceof NangoClientErrorV1 && error.code === "unavailable") return statusResponse(attempt);
        throw error;
      }
      if (connection === undefined) return statusResponse(attempt);
      if (!tagsMatch(connection, attempt, this.options.organization_id)) throw new SlackConnectionRefusedErrorV1("attempt_mismatch");
      // Ownership can end during Slack's auth.test, so it is checked again before the activation write.
      const verifier: SlackConnectionVerifierV1 = { verifyConnection: async (token, signal) => {
        const verified = await this.options.verifier.verifyConnection(token, signal);
        this.owner(accessToken);
        if (attempt.status !== "pending" || !this.credentialIsCurrent(credential)) {
          throw new AuthorityOperationError("conflict", "Slack setup changed; start setup again");
        }
        return verified;
      } };
      const activation = {
        database: this.options.database, secrets: this.options.secrets, verifier,
        authority_id: this.options.authority_id, organization_id: this.options.organization_id, state_lineage_id: this.options.state_lineage_id,
        credential, nango: connection,
        now: () => this.now(), new_connection_id: this.options.new_connection_id ?? (() => `con_${randomUUID()}`),
      };
      const activated = attempt.rebind === null
        ? await activateNangoSlackConnectionV1(activation)
        : await rebindNangoSlackConnectionV1({
          ...activation,
          rebind: attempt.rebind,
          assert_lost: async () => {
            if (!await missingNangoConnectionV1(this.options.nango.client, attempt.rebind!.nango_connection_id)) {
              throw new SlackConnectionConflictError("the lost Nango connection is back");
            }
          },
          assert_owner: () => { this.owner(accessToken); },
        });
      this.options.health.clear();
      const result: OrganizationSlackInstallResultV1 = { kind: activated.kind, workspace_id: activated.connection.provider_tenant_id };
      this.settle(attempt, "complete", null, result);
    } catch (error) {
      if (error instanceof AuthorityOperationError) {
        // Only thrown before the activation write.
        this.settle(attempt, "cancelled");
        throw error;
      }
      // A rebind reads Nango once more after Slack's check, so an outage can also surface here.
      if (error instanceof NangoClientErrorV1 && error.code === "unavailable") return statusResponse(attempt);
      const reason = failureReason(error);
      const bound = attempt.reconnect ?? attempt.rebind;
      if (bound !== null && (
        disconnectsBoundConnection(reason) ||
        (error instanceof NangoClientErrorV1 && error.code === "not_found")
      )) {
        this.options.health.markNeedsReinstall(bound.state_sha256);
      }
      this.settle(attempt, "failed", reason);
    } finally {
      this.busy = false;
      this.checking = null;
    }
    return statusResponse(attempt);
  }

  async cancelInstall(input: unknown, accessToken: string): Promise<OrganizationSlackInstallStatusResponseV1> {
    const attempt = this.ownedAttempt(input, this.owner(accessToken));
    if (typeof attempt === "string") return this.expired(attempt);
    // An activation already under way finishes; its status read reports the outcome.
    if (attempt.status === "pending" && this.checking !== attempt.attempt_id) this.settle(attempt, "cancelled");
    return statusResponse(attempt);
  }

  organizationSetup(): OrganizationToolSetupStatusV4 {
    const active = readActiveSlackConnectionV1(this.options.database);
    if (active !== undefined) return this.options.health.needsReinstall(active.state_sha256) ? "needs_reinstall" : "connected";
    return findPendingSlackAppCredentialsV1(this.options.secrets) === undefined ? "not_set_up" : "app_created";
  }

  /** A corrupt or second pending app bundle reads as needing reinstall, so the tools listing still serves. */
  organizationSetupForCaller(accessToken: string): OrganizationToolSetupStatusV4 | null {
    const caller = this.options.authentication.authenticateAccess({ access_token: accessToken });
    if (caller.organization_id !== this.options.organization_id || caller.membership_type !== "owner") return null;
    try { return this.organizationSetup(); } catch { return "needs_reinstall"; }
  }

  private owner(accessToken: string): PersonAccessAuthorization {
    const caller = this.options.authentication.authenticateAccess({ access_token: accessToken });
    if (caller.organization_id !== this.options.organization_id) {
      throw new AuthorityOperationError("unauthorized", "person authentication failed");
    }
    if (caller.membership_type !== "owner") throw new AuthorityOperationError("unauthorized", "Only an organization owner can set up Slack.");
    return caller;
  }

  private request<T>(parse: () => T, message: string): T {
    try { return parse(); } catch { throw new AuthorityOperationError("invalid_request", message); }
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (this.busy) throw new AuthorityOperationError("conflict", IN_PROGRESS);
    this.busy = true;
    try {
      return await operation();
    } catch (error) {
      throw error instanceof AuthorityOperationError ? error : unavailable();
    } finally {
      this.busy = false;
    }
  }

  private activeNangoBundle(): FoundSlackAppCredentialsV1 | undefined {
    const active = readActiveSlackConnectionV1(this.options.database);
    return active === undefined
      ? undefined
      : findSlackAppCredentialsByReferenceSha256V1(this.options.secrets, active.state.credential_reference_sha256);
  }

  private requireNoActiveConnection(): void {
    if (readActiveSlackConnectionV1(this.options.database) !== undefined) {
      throw new AuthorityOperationError("conflict", "Slack is already connected; an existing app can only be adopted before the first install");
    }
  }

  private credentialIsCurrent(credential: FoundSlackAppCredentialsV1): boolean {
    try { return this.options.secrets.read(credential.reference) === serializeSlackAppCredentialsV1(credential.credentials); }
    catch { return false; }
  }

  private installCredential(): FoundSlackAppCredentialsV1 {
    const active = this.activeNangoBundle();
    const pending = findPendingSlackAppCredentialsV1(this.options.secrets);
    if (pending !== undefined && active !== undefined && pending.credentials.app_id === active.credentials.app_id) {
      // A stray pending copy of the connected app must not start a second connection for it.
      this.options.secrets.remove(pending.reference);
      return active;
    }
    const credential = active ?? pending;
    if (credential === undefined) throw new AuthorityOperationError("conflict", "Slack app is not set up");
    return credential;
  }

  private beginResponse(attempt: InstallAttempt): OrganizationSlackInstallBeginResponseV1 {
    try {
      return validateOrganizationSlackInstallBeginResponseV1({ schema_version: 1, kind: "echo-organization-slack-install-v1",
        attempt_id: attempt.attempt_id, connect_link: attempt.connect_link, expires_at: attempt.expires_at });
    } catch {
      throw new AuthorityOperationError("invalid_output", "Nango returned an invalid connect link");
    }
  }

  private ownedAttempt(input: unknown, session: PersonAccessAuthorization): InstallAttempt | string {
    const { attempt_id } = this.request(() => validateOrganizationSlackInstallAttemptRequestV1(input), "Slack install attempt is invalid");
    const attempt = this.attempts.get(attempt_id);
    if (attempt === undefined) return attempt_id;
    if (!samePersonSession(attempt.session, session)) throw new AuthorityOperationError("unauthorized", "person authentication failed");
    if (attempt.status === "pending" && this.now() >= attempt.expires_at && this.checking !== attempt.attempt_id) this.settle(attempt, "expired");
    return attempt;
  }

  private expired(attemptId: string): OrganizationSlackInstallStatusResponseV1 {
    return statusResponse({ attempt_id: attemptId, status: "expired", failure_reason: null, result: null });
  }

  private expireAndTrim(now: string): void {
    for (const attempt of this.attempts.values()) {
      if (attempt.status === "pending" && now >= attempt.expires_at) this.settle(attempt, "expired");
    }
    // Map order is creation order, so the oldest finished attempts go first.
    const finished = [...this.attempts.values()].filter((attempt) => attempt.status !== "pending");
    while (this.attempts.size >= MAX_ATTEMPTS && finished.length > 0) this.attempts.delete(finished.shift()!.attempt_id);
  }

  private settle(
    attempt: InstallAttempt,
    status: Exclude<InstallAttempt["status"], "pending">,
    failure_reason: InstallAttempt["failure_reason"] = null,
    result: InstallAttempt["result"] = null,
  ): void {
    attempt.status = status;
    attempt.failure_reason = failure_reason;
    attempt.result = result;
    attempt.credential = null;
  }

  private pendingAttempt(): InstallAttempt | undefined {
    return [...this.attempts.values()].find((attempt) => attempt.status === "pending");
  }

  private now(): string { return this.options.now?.() ?? new Date().toISOString(); }
}
