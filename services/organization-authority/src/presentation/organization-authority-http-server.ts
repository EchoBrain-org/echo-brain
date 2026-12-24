import {
  PERSON_ASK_CLIENT_NOW_HEADER_V1, PERSON_ASK_TIME_ZONE_HEADER_V1, validatePersonAskTimeContextV1, type PersonAskTimeContextV1,
} from "@echo-brain/organization-api";
import type { PersonAskProgressErrorStatusV1 } from "@echo-brain/organization-api";
import { startPersonAskProgressStreamV1, type PersonAskProgressStreamV1 } from "./person-ask-progress-stream-v1.js";
import {
  PERSON_DIRECTORY_PATH_V1, PERSON_PROJECTS_PATH_V1, PERSON_PROJECTS_PATH_V2, PERSON_PROJECT_RENAME_PATH_V1, PERSON_PROJECT_ARCHIVE_PATH_V1, PERSON_PROJECT_LEAVE_PATH_V1, PERSON_UPDATES_PATH_V3, PROJECT_CONTEXT_RESPONSE_MAX_BYTES, PERSON_DOCUMENT_TRANSFER_DEADLINE_MS,
  validateProjectCreateV1, validateProjectCreateReceiptV1,
  validateProjectRenameV1, validateProjectArchiveV1, validateProjectLeaveV1, validateProjectSettingsReceiptV1,
  validateProjectListV2, validateProjectPageRequestV2, validateProjectSummaryV2,
  validateProjectIdV1,
  validateProjectContextBrowseV1, validateProjectMembersV1,
  validateProjectDirectorySearchV1, validateProjectDirectoryV1,
  validateOrganizationDirectorySearchV1, validateOrganizationDirectoryV1,
  validateProjectMemberAddV1, validateProjectMemberSetV1, validateProjectMemberRemoveV1, validateProjectMutationReceiptV1,
  validateProjectContextAssociateV1, validateProjectContextDissociateV1,
  validatePersonUpdateRequestId,
  validatePersonUpdateSubmitV3, validatePersonUpdateReceiptV3, validatePersonUpdateStatusResultV3,
} from '@echo-brain/organization-api';
import type { ProjectContextApplicationV1 } from '../application/ports/project-context-v1.js';
import type { PersonDocumentApplicationV1 } from '../application/ports/document-v1.js';
import type { PersonDocumentUploadStagingV1 } from '../application/ports/document-upload-staging-v1.js';
import { createPersonDocumentsHttpHandlerV1, uniqueMemberJsonV1 } from './person-documents-http-route-v1.js';
import { PERSON_DOCUMENTS_PATH_V2, MAX_ORGANIZATION_API_BODY_BYTES, PERSON_UPDATE_REQUEST_MAX_BYTES_V1 } from '@echo-brain/organization-api';
import { PERSON_EMPLOYEES_PATH_V1, PERSON_RECORDS_PATH_V1, validatePersonRecordSearchRequestV2 } from "@echo-brain/organization-api";
import { PersonQueryInputError, isOrganizationApiValidationError } from "@echo-brain/organization-api";
import { annotateCoreRuntimeV1, observeCoreRuntimeV1, type CoreRuntimeObservationScopeV1 } from "@echo-brain/organization-authority-kernel/shared/core-runtime-observation-v1";
import { Buffer } from "node:buffer";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { isIP } from "node:net";
import {
  ORGANIZATION_API_AUTHORITY_DESCRIPTOR_PATH,
  validateOrganizationPersonOidcBeginRequest,
  validateOrganizationPersonSessionRefreshRequest,
} from "@echo-brain/organization-api";
import { AuthorityOperationError } from "@echo-brain/organization-authority-kernel/domain/errors";
import {
  PERSON_SESSION_OIDC_BEGIN_PATH,
  PERSON_SESSION_OIDC_CALLBACK_PATH,
  PERSON_SESSION_REFRESH_PATH,
  PERSON_SESSION_REVOCATIONS_PATH,
} from "./person-identity-session-http-application.js";
import {
  PersonOidcIdentityNotBoundError,
  PersonOidcRetryableError,
  type PersonIdentitySessionApplication,
} from "../application/person-identity-sessions.js";
import type { OrganizationAuthorityDescriptorV1 } from "@echo-brain/organization-protocol";
import type { ProviderHttpApplicationV1, ProviderHttpRouteV1, ProviderHttpResponseV1 } from "@echo-brain/organization-authority-kernel/application/ports/provider-http-application-v1";
import type { PersonRecordReadHttpApplicationV1 } from "./person-record-read-http-application.js";
import type { PersonRecordSearchHttpApplicationV1 } from "./person-record-search-http-application.js";
import type { PersonEmployeeHttpApplication } from "./person-employee-http-application.js";
import {
  PERSON_ANSWER_PATH_V7,
  PERSON_RUNS_PATH_V1,
  PERSON_RESEARCH_EVAL_READ_PATH_V1,
  PERSON_RESEARCH_EVAL_START_PATH_V1,
  PERSON_SOURCE_EVIDENCE_PATH_V1,
  validatePersonAnswerRequestV3,
  validatePersonRunsRequestV1,
  validatePersonResearchEvalReadRequestV1,
  validatePersonResearchEvalStartRequestV1,
  validatePersonSourceEvidenceReadRequestV1,
} from "@echo-brain/organization-api";
import type { PersonSourceEvidenceHttpApplicationV1 } from "./person-source-evidence-http-application.js";
import type { PersonAnswerV7HttpApplication } from "./person-live-answer-http-application.js";
import type { PersonResearchEvalHttpApplicationV1 } from "./person-research-eval-http-application.js";
import type { PersonDocumentReviewsHttpApplicationV1 } from './person-document-reviews-http-application.js';
import { startDocumentReviewKeptAliveReplyV1, type DocumentReviewKeptAliveReplyV1 } from './document-review-kept-alive-reply-v1.js';
import { PERSON_DOCUMENT_REVIEWS_PATH_V1, validateDocumentReviewRequestV1 } from '@echo-brain/organization-api';
import type { PersonTriggerRunsHttpApplicationV1 } from './person-trigger-runs-http-application.js';
import { PERSON_ASK_CHECK_PATH_V1, validatePersonAskCheckRequestV1 } from '@echo-brain/organization-api';
import type { PersonAskCheckHttpApplicationV1 } from './person-ask-check-http-application.js';
import {
  PERSON_LIST_PATH_V1,
  PERSON_OPEN_PATH_V1,
  validatePersonListRequestV1,
  validatePersonOpenRequestV1,
} from "@echo-brain/organization-api";
import type { PersonListHttpApplicationV1 } from "./person-list-http-application-v1.js";
import { CAPTURE_REQUEST_BYTES, PERSON_CHANGES_ROUTE_V1, PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1, PERSON_TOOL_REQUEST_MAX_BYTES_V1 } from '@echo-brain/organization-api';
import type { PersonChangesHttpApplicationV1 } from "./person-changes-http-application.js";
import { PERSON_PROJECT_ACTIVITY_PATH_V1, PERSON_PROJECT_ACTIVITY_OWN_NOTES_QUERY } from '@echo-brain/organization-api';
import type { PersonProjectActivityHttpApplicationV1 } from "./person-project-activity-http-application.js";

/**
 * Request body bounds, one per route family. They are transport bounds: the most one request may carry, refused whole
 * with "request body is too large" before it is buffered further, and the only limit on how much a person sends.
 * - Person and project JSON (Ask with its previous turns, source checks, reads, sign-in, employees, record search,
 *   notes, project and settings bodies): the organization API's one bound, `MAX_ORGANIZATION_API_BODY_BYTES` (1 MiB),
 *   which the CLI client and the desktop hold a request to as well.
 * - Provider routes (webhooks and sign-in callbacks from a provider, before any person is known, and a Person tool's
 *   requests): `PERSON_TOOL_REQUEST_MAX_BYTES_V1` (64 KiB), which the client's tool transport holds a request to, with
 *   its query string at 8 KiB. Personal meeting intake allows CAPTURE_REQUEST_BYTES for a finished transcript.
 */
const PERSON_REQUEST_BODY_MAX_BYTES = MAX_ORGANIZATION_API_BODY_BYTES;
const PROVIDER_REQUEST_BODY_MAX_BYTES = PERSON_TOOL_REQUEST_MAX_BYTES_V1;
const MAXIMUM_PROVIDER_QUERY_BYTES = 8 * 1024;
const MAXIMUM_PROVIDER_RESPONSE_BYTES = 64 * 1024;
const PROVIDER_CALLBACK_PAGE_MAX_BYTES = 16_384;
const OIDC_BEGIN_CLIENT_WINDOW_MS = 60 * 1000;
const OIDC_BEGIN_CLIENT_LIMIT = 10;
const MAXIMUM_TRACKED_OIDC_BEGIN_CLIENTS = 1024;

/**
 * Provider ingress is selected at composition time, but it must never take
 * ownership of an Authority route. Keep this list beside the dispatch below:
 * a new built-in route has to be reserved before an adapter can be mounted.
 */
const ORGANIZATION_AUTHORITY_HTTP_ROUTES = new Set<string>([
  `GET ${ORGANIZATION_API_AUTHORITY_DESCRIPTOR_PATH}`,
  `POST ${PERSON_SESSION_OIDC_BEGIN_PATH}`,
  `GET ${PERSON_SESSION_OIDC_CALLBACK_PATH}`,
  `POST ${PERSON_SESSION_REFRESH_PATH}`,
  `POST ${PERSON_SESSION_REVOCATIONS_PATH}`,
  `GET ${PERSON_EMPLOYEES_PATH_V1}`,
  `POST ${PERSON_EMPLOYEES_PATH_V1}`,
  `PUT ${PERSON_EMPLOYEES_PATH_V1}`,
  `DELETE ${PERSON_EMPLOYEES_PATH_V1}`,
  `GET ${PERSON_RECORDS_PATH_V1}`,
  `POST ${PERSON_RECORDS_PATH_V1}`,
  `POST ${PERSON_ANSWER_PATH_V7}`,
  `POST ${PERSON_DOCUMENT_REVIEWS_PATH_V1}`,
  `POST ${PERSON_ASK_CHECK_PATH_V1}`,
  // Composed only on staging, but reserved everywhere so no adapter can shadow them.
  `POST ${PERSON_RESEARCH_EVAL_START_PATH_V1}`,
  `POST ${PERSON_RESEARCH_EVAL_READ_PATH_V1}`,
  `GET ${PERSON_CHANGES_ROUTE_V1}`,
  `GET ${PERSON_PROJECT_ACTIVITY_PATH_V1}`,
  `POST ${PERSON_SOURCE_EVIDENCE_PATH_V1}`,
  `POST ${PERSON_LIST_PATH_V1}`,
  `POST ${PERSON_OPEN_PATH_V1}`,
  `POST ${PERSON_RUNS_PATH_V1}`,
]);

function routeKey(method: string, path: string): string {
  return `${method} ${path}`;
}
interface AuthorityOidcAuthorizationUrlProvider {
  buildAuthorizationUrl(
    input: ReturnType<PersonIdentitySessionApplication["beginOidcLogin"]>,
  ): string | Promise<string>;
}

export interface OrganizationAuthorityHttpServerOptions {
  /** Lifecycle ingress fence, including pipelined requests on existing sockets. */
  readonly is_closing?: () => boolean;
  readonly core_runtime_observation?: CoreRuntimeObservationScopeV1;
  readonly descriptor: OrganizationAuthorityDescriptorV1;
  readonly sessions: PersonIdentitySessionApplication;
  readonly oidc_provider: AuthorityOidcAuthorizationUrlProvider;
  readonly expected_issuer: string;
  readonly person_external_identity_link?: ProviderHttpApplicationV1;
  readonly person_tools: ProviderHttpApplicationV1;
  readonly person_record_read: PersonRecordReadHttpApplicationV1;
  readonly person_record_search: PersonRecordSearchHttpApplicationV1;
  readonly person_employees: PersonEmployeeHttpApplication;
  /**
   * Ask (`/v7`, the V8 answer, research tool contract v1): it may read and cite live tickets and pages, ECHO's shared
   * follow-ups (ADR-0040), and the asker's projects, people, tools and their connected tools' containers.
   */
  readonly person_answer_v7: PersonAnswerV7HttpApplication;
  /** The Ask source check (ADR-0047); it needs no answer model, and reads the database and the caller's own tool connections. */
  readonly person_ask_check: PersonAskCheckHttpApplicationV1;
  readonly person_research_eval?: PersonResearchEvalHttpApplicationV1;
  readonly person_trigger_runs: PersonTriggerRunsHttpApplicationV1;
  readonly person_tool_connections?: readonly ProviderHttpApplicationV1[];
  readonly person_source_evidence: PersonSourceEvidenceHttpApplicationV1;
  /** The person list and open by ref (ADR-0024); it needs no answer model. */
  readonly person_list: PersonListHttpApplicationV1;
  /** The change check (ADR-0036); it needs no answer model and reads only the database. */
  readonly person_changes: PersonChangesHttpApplicationV1;
  /** Project activity (Ask timeline v1, C2); like the change check, it needs no answer model and reads only the database. */
  readonly person_project_activity: PersonProjectActivityHttpApplicationV1;
  readonly project_context: ProjectContextApplicationV1;
  readonly person_document_reviews?: PersonDocumentReviewsHttpApplicationV1;
  readonly person_documents: PersonDocumentApplicationV1;
  readonly document_upload_staging: PersonDocumentUploadStagingV1;
}

function providerIngressRoutes(
  options: OrganizationAuthorityHttpServerOptions,
): ReadonlyMap<string, { readonly route: ProviderHttpRouteV1; readonly accept: ProviderHttpApplicationV1["accept"] }> {
  const mounted = new Map<string, { readonly route: ProviderHttpRouteV1; readonly accept: ProviderHttpApplicationV1["accept"] }>();
  for (const application of [options.person_external_identity_link, options.person_tools, ...(options.person_tool_connections ?? [])]) {
    if (application === undefined) continue;
    const routeIds = new Set<string>();
    for (const route of application.routes) {
      const parsed = new URL(route.path, "http://localhost");
      if (
        (route.method !== "GET" && route.method !== "POST") ||
        !route.path.startsWith("/") || route.path.startsWith("//") ||
        parsed.pathname !== route.path || parsed.search !== "" || parsed.hash !== "" ||
        route.route_id.length === 0 || routeIds.has(route.route_id)
      ) throw new Error("invalid provider ingress route");
      routeIds.add(route.route_id);
      const key = routeKey(route.method, route.path);
      // The Person families the Authority serves stay reserved as a whole, so no adapter can mount a path under one.
      if (ORGANIZATION_AUTHORITY_HTTP_ROUTES.has(key) ||
        [PERSON_UPDATES_PATH_V3, PERSON_PROJECTS_PATH_V1, PERSON_PROJECTS_PATH_V2, PERSON_DIRECTORY_PATH_V1, PERSON_DOCUMENTS_PATH_V2]
          .some(path => route.path === path || route.path.startsWith(`${path}/`))) {
        throw new Error(`provider ingress route collides with Authority route: ${key}`);
      }
      if (mounted.has(key)) {
        throw new Error(`provider ingress route is configured more than once: ${key}`);
      }
      // Dispatch the same configuration that passed collision checks, even
      // if an adapter later mutates its original route array or objects.
      mounted.set(key, { route: Object.freeze({ ...route }), accept: application.accept.bind(application) });
    }
  }
  return mounted;
}

interface PendingLoopbackHandoff {
  readonly url: string;
  readonly token: string;
  readonly expires_at: string;
}

interface OidcBeginClientWindow {
  readonly started_at: number;
  readonly count: number;
}

function isLoopbackAddress(value: string | undefined): boolean {
  return value === "127.0.0.1" || value === "::1" || value === "::ffff:127.0.0.1";
}

function oidcBeginClient(request: IncomingMessage): string {
  const peer = request.socket.remoteAddress;
  const forwarded = request.headers["x-echo-client-ip"];
  // Authority accepts its public traffic only from the local Caddy proxy.
  // Caddy writes this dedicated header as one IP, so never trust it from a
  // non-loopback peer or accept a multi-hop value.
  if (
    isLoopbackAddress(peer) &&
    typeof forwarded === "string" &&
    !forwarded.includes(",") &&
    isIP(forwarded) !== 0
  ) {
    return forwarded;
  }
  return peer ?? "unknown";
}

function admitOidcBeginClient(
  windows: Map<string, OidcBeginClientWindow>,
  client: string,
  now: number,
): boolean {
  for (const [candidate, window] of windows) {
    if (now - window.started_at >= OIDC_BEGIN_CLIENT_WINDOW_MS)
      windows.delete(candidate);
  }
  const current = windows.get(client);
  if (current === undefined) {
    if (windows.size >= MAXIMUM_TRACKED_OIDC_BEGIN_CLIENTS) return false;
    windows.set(client, { started_at: now, count: 1 });
    return true;
  }
  if (current.count >= OIDC_BEGIN_CLIENT_LIMIT) return false;
  windows.set(client, { started_at: current.started_at, count: current.count + 1 });
  return true;
}

function json(response: ServerResponse, status: number, body: unknown): void {
  const bytes = Buffer.from(JSON.stringify(body), "utf8");
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(bytes.byteLength),
    "cache-control": "no-store",
  });
  response.end(bytes);
}

function noContent(response: ServerResponse): void {
  response.writeHead(204, { "cache-control": "no-store" });
  response.end();
}

function providerResponse(response: ServerResponse, result: ProviderHttpResponseV1): void {
  if (![200, 201, 202].includes(result.status)) throw new Error("invalid provider response status");
  let bytes: Buffer;
  let contentType: string | undefined;
  let maximum = MAXIMUM_PROVIDER_RESPONSE_BYTES;
  if ("raw_body" in result) {
    if (
      !(result.raw_body instanceof Uint8Array) ||
      (result.content_type !== undefined && result.content_type !== "text/plain" && result.content_type !== "application/octet-stream") ||
      (result.raw_body.byteLength > 0 && result.content_type === undefined)
    ) throw new Error("invalid provider response bytes");
    if (result.raw_body.byteLength > maximum) throw new Error("provider response is too large");
    bytes = Buffer.from(result.raw_body);
    contentType = result.content_type;
  } else if (result.content_type === "text/html") {
    if (typeof result.body !== "string") throw new Error("invalid provider callback page");
    maximum = PROVIDER_CALLBACK_PAGE_MAX_BYTES;
    if (Buffer.byteLength(result.body, "utf8") > maximum) throw new Error("provider response is too large");
    bytes = Buffer.from(result.body, "utf8");
    contentType = "text/html; charset=utf-8";
  } else {
    if (result.content_type !== undefined) throw new Error("invalid provider response content type");
    maximum = PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1;
    bytes = Buffer.from(JSON.stringify(result.body), "utf8");
    contentType = "application/json; charset=utf-8";
  }
  if (bytes.byteLength > maximum) throw new Error("provider response is too large");
  response.writeHead(result.status, {
    ...(contentType === undefined ? {} : { "content-type": contentType }),
    "content-length": String(bytes.byteLength),
    "cache-control": "no-store",
    ...(result.content_type === "text/html" ? {
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    } : "raw_body" in result && bytes.byteLength > 0 ? {
      "x-content-type-options": "nosniff",
    } : {}),
  });
  response.end(bytes);
}

/**
 * The credential stays out of the callback URL and browser history. The only
 * receiver is the exact, sealed localhost target created by this CLI run.
 */
function loopbackHandoffPage(input: {
  url: string;
  token: string;
  session: unknown;
}): Buffer {
  const session = Buffer.from(JSON.stringify(input.session), "utf8").toString(
    "base64url",
  );
  return Buffer.from(
    `<!doctype html><meta charset="utf-8"><title>Echo sign-in complete</title><p>Completing sign-in…</p><form id="handoff" method="post" action="${input.url}"><input type="hidden" name="token" value="${input.token}"><input type="hidden" name="session" value="${session}"></form><script>document.getElementById("handoff").submit()</script>`,
    "utf8",
  );
}

function html(response: ServerResponse, page: Buffer, contentSecurityPolicy: string): void {
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": String(page.byteLength),
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "content-security-policy": contentSecurityPolicy,
  });
  response.end(page);
}

function handoffHtml(response: ServerResponse, value: {
  url: string;
  token: string;
  session: unknown;
}): void {
  const page = loopbackHandoffPage(value);
  const receiverOrigin = new URL(value.url).origin;
  html(response, page, `default-src 'none'; base-uri 'none'; form-action ${receiverOrigin}; script-src 'unsafe-inline'`);
}

function handoffErrorHtml(
  response: ServerResponse,
  value: {
    url: string;
    token: string;
    code: "identity_not_bound" | "retryable";
  },
): void {
  const receiverOrigin = new URL(value.url).origin;
  const page = Buffer.from(
    `<!doctype html><meta charset="utf-8"><title>Echo sign-in</title><p>Completing sign-in…</p><form id="handoff" method="post" action="${value.url}"><input type="hidden" name="token" value="${value.token}"><input type="hidden" name="error" value="${value.code}"></form><script>document.getElementById("handoff").submit()</script>`,
    "utf8",
  );
  html(response, page, `default-src 'none'; base-uri 'none'; form-action ${receiverOrigin}; script-src 'unsafe-inline'`);
}

function expiredHandoffHtml(response: ServerResponse): void {
  const page = Buffer.from(
    "<!doctype html><meta charset=\"utf-8\"><title>Echo sign-in expired</title><p>Sign-in expired. Return to your terminal and rerun the exact command that started sign-in.</p>",
    "utf8",
  );
  html(response, page, "default-src 'none'; base-uri 'none'");
}

function fail(response: ServerResponse, status: number, code: string, message = "request failed"): void {
  json(response, status, { error: { code, message } });
}

/**
 * A request its validator refused, answered with the validator's own code and message so the person learns which rule
 * it broke. Only the API's validation errors become one: their messages are static, name a field or rule, and never
 * echo the request's content. It is an `invalid_request` wherever an Authority error is passed on.
 */
class RequestRefusal extends AuthorityOperationError {
  constructor(readonly wire_code: string, message: string) {
    super("invalid_request", message);
    this.name = "RequestRefusal";
  }
}

/** What an error envelope may say: a short, trimmed line with no control character. */
const SAYABLE = (message: string): boolean => message.length > 0 && message.length <= 1000 && message.trim() === message && !/[\u0000-\u001f\u007f]/u.test(message);

/** The refusal a validator's error becomes. Any other error is a generic refusal: its message may not be static. */
function requestRefusal(error: unknown, codes: "own" | "invalid_request" = "own"): Error {
  if (error instanceof PersonQueryInputError && /^[a-z][a-z0-9_]*$/u.test(error.code) && SAYABLE(error.message)) {
    return new RequestRefusal(codes === "own" ? error.code : "invalid_request", error.message);
  }
  if (isOrganizationApiValidationError(error)) {
    const message = error.message.replace(/^organization API: /u, "");
    if (SAYABLE(message)) return new RequestRefusal("invalid_request", message);
  }
  return new AuthorityOperationError("invalid_request", "request is invalid");
}

function failureOf(error: unknown): { readonly status: PersonAskProgressErrorStatusV1; readonly code: string; readonly message: string } {
  if (error instanceof RequestRefusal) return { status: 400, code: error.wire_code, message: error.message };
  if (!(error instanceof AuthorityOperationError)) return { status: 500, code: "internal", message: "request failed" };
  const status =
    error.code === "unauthorized"
      ? 401
      : error.code === "not_found"
        ? 404
        : error.code === "conflict" || error.code === "quota_exceeded"
          ? 409
          : error.code === "invalid_output"
            ? 502
            : error.code === "unavailable"
              ? 503
              : error.code === "rate_limited"
                ? 429
                : 400;
  return { status, code: error.code, message: "request failed" };
}

async function rawBody(request: IncomingMessage, maximum = PERSON_REQUEST_BODY_MAX_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.byteLength;
    if (size > maximum)
      throw new AuthorityOperationError(
        "invalid_request",
        "request body is too large",
      );
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, size);
}

function singletonHeaders(
  headers: IncomingMessage["headers"],
): Readonly<Record<string, string | undefined>> {
  const result: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value === "string") result[name] = value;
  }
  return Object.freeze(result);
}

async function body(request: IncomingMessage): Promise<unknown> {
  // A body past the transport bound keeps rawBody's own reason; only one that is not JSON is "invalid".
  const raw = await rawBody(request);
  try {
    return JSON.parse(raw.toString("utf8")) as unknown;
  } catch {
    throw new AuthorityOperationError(
      "invalid_request",
      "request body is invalid",
    );
  }
}

/**
 * Person JSON reads share transport mechanics while application ports own authorization and audit. A body that is too
 * large or not JSON, and a request its validator refuses, say so (requestRefusal).
 */
async function personBody<Request>(request: IncomingMessage, validate: (value: unknown) => Request): Promise<Request> {
  let value: unknown;
  try { value = await body(request); }
  catch (error) {
    if (error instanceof AuthorityOperationError && error.code === "invalid_request") throw new RequestRefusal("invalid_request", error.message);
    throw error;
  }
  try { return validate(value); }
  catch (error) { throw requestRefusal(error); }
}

type PersonPostHandler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;

/** A Person read GET (the change check, ADR-0036; project activity, ADR-0047): no body or audit row. */
interface PersonReadGetApplication {
  read(input: { readonly access_token: string; readonly signal?: AbortSignal }): Promise<unknown>;
}

/** Original-source reads validate the body before checking the bearer, then release synchronously. */
function personSourcePost(application: PersonSourceEvidenceHttpApplicationV1): PersonPostHandler {
  return async (request, response) => {
    const requestBody = await personBody(request, validatePersonSourceEvidenceReadRequestV1);
    json(response, 200, application.readSource({ access_token: accessToken(request.headers.authorization), request: requestBody }));
  };
}

/** An Ask's optional clock and time zone headers as its options. An invalid one is `invalid_request`. */
function askOptions(request: IncomingMessage): { readonly time_context?: PersonAskTimeContextV1 } {
  let time_context: PersonAskTimeContextV1 | undefined;
  try { time_context = validatePersonAskTimeContextV1(request.headers[PERSON_ASK_CLIENT_NOW_HEADER_V1], request.headers[PERSON_ASK_TIME_ZONE_HEADER_V1]); }
  catch { throw new AuthorityOperationError('invalid_request', 'Ask time context is invalid'); }
  return time_context === undefined ? {} : { time_context };
}

/** List and other cancellable reads check the bearer and install cancellation before reading any body bytes. */
function personCancellablePost<Application, Request>(
  application: Application,
  validate: (value: unknown) => Request,
  read: (application: Application, input: { readonly access_token: string; readonly request: Request; readonly signal: AbortSignal }, raw: IncomingMessage) => Promise<unknown>,
): PersonPostHandler {
  return async (request, response) => {
    const access_token = accessToken(request.headers.authorization);
    const disconnect = disconnectSignal(request, response);
    try {
      const requestBody = await personBody(request, validate);
      json(response, 200, await read(application, { access_token, request: requestBody, signal: disconnect.signal }, request));
    } finally { disconnect.dispose(); }
  };
}

/**
 * `POST /v1/person/document-reviews`. Once a model is asked for a draft the reply is kept alive (ADR-0060); a failure
 * before that is the JSON error, and one after it travels in the kept-alive reply with its own status.
 */
function personDocumentReviewPost(application: PersonDocumentReviewsHttpApplicationV1): PersonPostHandler {
  return async (request, response) => {
    const access_token = accessToken(request.headers.authorization);
    const disconnect = disconnectSignal(request, response);
    const kept: { reply?: DocumentReviewKeptAliveReplyV1 } = {};
    try {
      const requestBody = await personBody(request, validateDocumentReviewRequestV1);
      const result = await application.review({
        access_token, request: requestBody, signal: disconnect.signal,
        on_model_start: () => { kept.reply ??= startDocumentReviewKeptAliveReplyV1(response); },
      });
      if (kept.reply === undefined) json(response, 200, result);
      else kept.reply.end(200, result);
    } catch (error) {
      if (kept.reply === undefined) throw error;
      if (disconnect.signal.aborted) kept.reply.close();
      else {
        const { status, code, message } = failureOf(error);
        streamedFailureStatus.set(response, status);
        kept.reply.end(status, { error: { code, message } });
      }
    } finally { disconnect.dispose(); }
  };
}

/**
 * The status a streamed Ask's terminal error event carried, by its response.
 * Once the stream starts the HTTP status is 200, so the request's span
 * records this one instead, as the JSON route's failure would (ADR-0039).
 */
const streamedFailureStatus = new WeakMap<ServerResponse, number>();

/**
 * `POST /v7/person/ask`, the V8 answer (research tool contract v1): the only
 * Ask route, since `/v3` to `/v6` were retired. Every Ask streams as
 * server-sent events in Ask progress V3 (ADR-0039) once the request
 * authenticated and validated; before that, a failure is the JSON error. The
 * plain JSON answer and the opt-in header were retired on 2026-11-11. The
 * request may carry the asker's previous turn (ADR-0047). A disconnect still
 * cancels the Ask, and nothing more is written.
 */
function personAskV7Post(application: PersonAnswerV7HttpApplication): PersonPostHandler {
  return async (request, response) => {
    const access_token = accessToken(request.headers.authorization);
    const disconnect = disconnectSignal(request, response);
    let stream: PersonAskProgressStreamV1 | undefined;
    try {
      const requestBody = await personBody(request, validatePersonAnswerRequestV3);
      const answered = await application.askWithProgress({
        access_token, request: requestBody, ...askOptions(request), signal: disconnect.signal,
        on_start: () => { stream ??= startPersonAskProgressStreamV1(response); },
        on_progress: event => { stream?.step(event); },
      });
      stream ??= startPersonAskProgressStreamV1(response);
      stream.end({ type: "answer", response: answered.response, receipt: answered.receipt });
    } catch (error) {
      if (stream === undefined) throw error;
      if (disconnect.signal.aborted) stream.close();
      else {
        const { status, code, message } = failureOf(error);
        streamedFailureStatus.set(response, status);
        stream.end({ type: "error", status, error: { code, message } });
      }
    } finally { disconnect.dispose(); }
  };
}

/** A disconnected client must stop the bounded Ask loop without releasing a response. */
function disconnectSignal(request: IncomingMessage, response: ServerResponse): { readonly signal: AbortSignal; dispose(): void } {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const responseClose = () => {
    if (!response.writableEnded) abort();
  };
  request.once("aborted", abort);
  response.once("close", responseClose);
  return Object.freeze({
    signal: controller.signal,
    dispose() {
      request.removeListener("aborted", abort);
      response.removeListener("close", responseClose);
    },
  });
}

function accessToken(value: string | undefined): string {
  if (value === undefined || !value.startsWith("Bearer ")) {
    throw new AuthorityOperationError(
      "unauthorized",
      "person authentication failed",
    );
  }
  return value.slice("Bearer ".length);
}

function recordLimit(url: URL): number | undefined {
  const values = [...url.searchParams.entries()];
  if (values.length === 0) return undefined;
  if (values.length !== 1 || values[0]?.[0] !== "limit") {
    throw new AuthorityOperationError("invalid_request", "request is invalid");
  }
  const raw = values[0][1];
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new AuthorityOperationError("invalid_request", "request is invalid");
  }
  const limit = Number(raw);
  if (!Number.isSafeInteger(limit)) {
    throw new AuthorityOperationError("invalid_request", "request is invalid");
  }
  return limit;
}

function recordSha256(url: URL): `sha256:${string}` | undefined {
  const value = url.searchParams.get("record_sha256");
  if (value === null) return undefined;
  if (
    [...url.searchParams.entries()].length !== 1 ||
    !/^sha256:[a-f0-9]{64}$/.test(value)
  ) {
    throw new AuthorityOperationError("invalid_request", "request is invalid");
  }
  return value as `sha256:${string}`;
}

function recordSearchInput(value: unknown): {
  readonly query: string;
  readonly limit?: number;
} {
  try { return validatePersonRecordSearchRequestV2(value); }
  catch (error) { throw requestRefusal(error); }
}

/** Validate transport input; a refusal names its rule, under the project family's one refusal code. */
function projectInput<T>(validate: (value: unknown) => T, value: unknown): T {
  try { return validate(value); }
  catch (error) { throw requestRefusal(error, "invalid_request"); }
}

async function projectBody(request: IncomingMessage, maximum = MAX_ORGANIZATION_API_BODY_BYTES): Promise<unknown> {
  try {
    return uniqueMemberJsonV1(await rawBody(request, maximum));
  } catch { throw new AuthorityOperationError('invalid_request', 'request failed'); }
}

function projectPage(url: URL): unknown {
  const page: Record<string, unknown> = {};
  for (const [key, value] of url.searchParams) {
    if ((key !== 'limit' && key !== 'cursor' && key !== 'status') || Object.hasOwn(page, key)) {
      throw new AuthorityOperationError('invalid_request', 'request failed');
    }
    if (key === 'limit' && !/^(?:[1-9]|10)$/.test(value)) {
      throw new AuthorityOperationError('invalid_request', 'request failed');
    }
    page[key] = key === 'limit' ? Number(value) : value;
  }
  return projectInput(validateProjectPageRequestV2, page);
}

function projectResponse(response: ServerResponse, status: number, value: unknown, validate: (value: unknown) => unknown): void {
  try {
    validate(value);
    if (Buffer.byteLength(JSON.stringify(value), 'utf8') > PROJECT_CONTEXT_RESPONSE_MAX_BYTES) {
      throw new Error('project response is too large');
    }
  } catch { throw new AuthorityOperationError('invalid_output', 'request failed'); }
  // Send the application's exact committed/audited response, not a normalized
  // replacement returned by a codec. There is no await after application release.
  json(response, status, value);
}

type ProjectBodyOperation = Exclude<keyof ProjectContextApplicationV1, 'listProjectsV2' | 'readProjectV2'>;
const PROJECT_BODY_ROUTES: ReadonlyMap<string, {
  readonly operation: ProjectBodyOperation;
  readonly request: (value: unknown) => unknown;
  readonly response: (value: unknown) => unknown;
  readonly status: number;
  /** The route's request body bound, an abuse bound; the organization API's 16 KiB when absent. */
  readonly maximum_body_bytes?: number;
}> = new Map([
  [PERSON_PROJECTS_PATH_V1, { operation: 'createProject', request: validateProjectCreateV1, response: validateProjectCreateReceiptV1, status: 201 }],
  [PERSON_PROJECT_RENAME_PATH_V1, { operation: 'renameProject', request: validateProjectRenameV1, response: validateProjectSettingsReceiptV1, status: 200 }],
  [PERSON_PROJECT_ARCHIVE_PATH_V1, { operation: 'archiveProject', request: validateProjectArchiveV1, response: validateProjectSettingsReceiptV1, status: 200 }],
  [PERSON_PROJECT_LEAVE_PATH_V1, { operation: 'leaveProject', request: validateProjectLeaveV1, response: validateProjectSettingsReceiptV1, status: 200 }],
  [`${PERSON_PROJECTS_PATH_V1}/members`, { operation: 'listMembers', request: validateProjectContextBrowseV1, response: validateProjectMembersV1, status: 200 }],
  [`${PERSON_PROJECTS_PATH_V1}/directory`, { operation: 'searchDirectory', request: validateProjectDirectorySearchV1, response: validateProjectDirectoryV1, status: 200 }],
  [PERSON_DIRECTORY_PATH_V1, { operation: 'searchOrganizationDirectory', request: validateOrganizationDirectorySearchV1, response: validateOrganizationDirectoryV1, status: 200 }],
  [`${PERSON_PROJECTS_PATH_V1}/members/add`, { operation: 'addMember', request: validateProjectMemberAddV1, response: validateProjectMutationReceiptV1, status: 200 }],
  [`${PERSON_PROJECTS_PATH_V1}/members/set`, { operation: 'setMember', request: validateProjectMemberSetV1, response: validateProjectMutationReceiptV1, status: 200 }],
  [`${PERSON_PROJECTS_PATH_V1}/members/remove`, { operation: 'removeMember', request: validateProjectMemberRemoveV1, response: validateProjectMutationReceiptV1, status: 200 }],
  [`${PERSON_PROJECTS_PATH_V1}/context/associate`, { operation: 'associateContext', request: validateProjectContextAssociateV1, response: validateProjectMutationReceiptV1, status: 200 }],
  [`${PERSON_PROJECTS_PATH_V1}/context/dissociate`, { operation: 'dissociateContext', request: validateProjectContextDissociateV1, response: validateProjectMutationReceiptV1, status: 200 }],
  // A note has no size of its own; its request body is held to 1 MiB against abuse.
  [PERSON_UPDATES_PATH_V3, { operation: 'submitUploadV3', request: validatePersonUpdateSubmitV3, response: validatePersonUpdateReceiptV3, status: 202, maximum_body_bytes: PERSON_UPDATE_REQUEST_MAX_BYTES_V1 }],
]);

/** Route selection returns a synchronous release callback after all input I/O. */
async function projectRoute(
  request: IncomingMessage, url: URL, application: ProjectContextApplicationV1,
): Promise<((response: ServerResponse) => void) | undefined> {
  const method = request.method ?? 'GET';
  const route = PROJECT_BODY_ROUTES.get(url.pathname);
  if (method === 'POST' && route !== undefined) {
    const token = accessToken(request.headers.authorization);
    if (url.search !== '') throw new AuthorityOperationError('invalid_request', 'request failed');
    const input = projectInput(route.request, await projectBody(request, route.maximum_body_bytes));
    return response => projectResponse(response, route.status, application[route.operation](token, input), route.response);
  }
  if (method !== 'GET') return undefined;
  // Static POST paths cannot be misinterpreted as project/request identifiers.
  if (route !== undefined) return undefined;
  const projectPath = url.pathname.startsWith(`${PERSON_PROJECTS_PATH_V2}/`)
    ? url.pathname.slice(PERSON_PROJECTS_PATH_V2.length + 1).split('/') : [];
  const uploadPath = url.pathname.startsWith(`${PERSON_UPDATES_PATH_V3}/`)
    ? url.pathname.slice(PERSON_UPDATES_PATH_V3.length + 1).split('/') : [];
  const list = url.pathname === PERSON_PROJECTS_PATH_V2;
  const readProject = projectPath.length === 1;
  const status = uploadPath.length === 1;
  if (!list && !readProject && !status) return undefined;
  const token = accessToken(request.headers.authorization);
  if ((!list && url.search !== '') || (await rawBody(request, MAX_ORGANIZATION_API_BODY_BYTES)).length !== 0) {
    throw new AuthorityOperationError('invalid_request', 'request failed');
  }
  if (list) {
    const page = projectPage(url);
    return response => projectResponse(response, 200, application.listProjectsV2(token, page), validateProjectListV2);
  }
  if (readProject) {
    const project = projectInput(validateProjectIdV1, projectPath[0]);
    return response => projectResponse(response, 200, application.readProjectV2(token, project), validateProjectSummaryV2);
  }
  const id = projectInput(validatePersonUpdateRequestId, uploadPath[0]);
  return response => projectResponse(response, 200, application.uploadStatusV3(token, id), validatePersonUpdateStatusResultV3);
}

export function createOrganizationAuthorityHttpServer(
  options: OrganizationAuthorityHttpServerOptions,
): Server {
  const providerRoutes = providerIngressRoutes(options);
  const documents = createPersonDocumentsHttpHandlerV1(
    options.person_documents, options.document_upload_staging, options.is_closing === undefined ? {} : { isClosing: options.is_closing },
  );
  const personReadPosts: ReadonlyMap<string, PersonPostHandler> = new Map([
    [PERSON_ANSWER_PATH_V7, personAskV7Post(options.person_answer_v7)],
    ...(options.person_document_reviews === undefined ? [] : [
      [PERSON_DOCUMENT_REVIEWS_PATH_V1, personDocumentReviewPost(options.person_document_reviews)],
    ] as const),
    [PERSON_ASK_CHECK_PATH_V1, personCancellablePost(options.person_ask_check, validatePersonAskCheckRequestV1, (application, input) => application.check(input))],
    ...(options.person_research_eval === undefined ? [] : [
      [PERSON_RESEARCH_EVAL_START_PATH_V1, personCancellablePost(options.person_research_eval, validatePersonResearchEvalStartRequestV1, (application, input) => application.start(input))],
      [PERSON_RESEARCH_EVAL_READ_PATH_V1, personCancellablePost(options.person_research_eval, validatePersonResearchEvalReadRequestV1, (application, input) => application.read(input))],
    ] as const),
    [PERSON_RUNS_PATH_V1, personCancellablePost(options.person_trigger_runs, validatePersonRunsRequestV1, (application, input, raw) => {
      const common = { access_token: input.access_token, ...(raw.headers['x-echo-meeting-sources'] === '1' ? { meeting_sources: true as const } : {}), ...(input.signal === undefined ? {} : { signal: input.signal }) };
      const request = input.request;
      switch (request.operation) {
        case 'list': return application.list(common);
        case 'start': return application.start({ ...common, request });
        case 'next': return application.next({ ...common, request });
        case 'retry': return application.retry({ ...common, request });
        case 'view': return application.view({ ...common, request });
        case 'home': return application.home({ ...common, request });
        case 'items': return application.items({ ...common, request });
        case 'item': return application.item({ ...common, request });
        case 'send': return application.send({ ...common, request });
        case 'set_state': return application.set_state({ ...common, request });
        case 'assign': return application.assign({ ...common, request });
        case 'send_item': return application.send_item({ ...common, request });
        case 'edit': return application.edit({ ...common, request });
        default: {
          // Every operation the API knows is served: one added to the API does not compile here until it is.
          const unserved: never = request;
          throw new Error(`Runs operation is not served: ${(unserved as { readonly operation: string }).operation}`);
        }
      }
    })],
    [PERSON_SOURCE_EVIDENCE_PATH_V1, personSourcePost(options.person_source_evidence)],
    [PERSON_LIST_PATH_V1, personCancellablePost(options.person_list, validatePersonListRequestV1, (application, input) => application.list(input))],
    [PERSON_OPEN_PATH_V1, personCancellablePost(options.person_list, validatePersonOpenRequestV1, (application, input) => application.open(input))],
  ]);
  const personReadGets: ReadonlyMap<string, PersonReadGetApplication> = new Map<string, PersonReadGetApplication>([
    [PERSON_CHANGES_ROUTE_V1, options.person_changes],
    [PERSON_PROJECT_ACTIVITY_PATH_V1, options.person_project_activity],
  ]);
  const handoffs = new Map<string, PendingLoopbackHandoff>();
  const oidcBeginWindows = new Map<string, OidcBeginClientWindow>();
  let activeHttp = 0;
  const server = createServer((request, response) => observeCoreRuntimeV1("http_request", async () => {
    const responseFinished = options.core_runtime_observation?.observer === undefined ? undefined :
      new Promise<void>((resolve) => { response.once("finish", resolve); response.once("close", resolve); });
    activeHttp += 1;
    annotateCoreRuntimeV1({ counts: { active_http: activeHttp } });
    try {
      if (options.is_closing?.()) {
        response.setHeader("connection", "close");
        throw new AuthorityOperationError("unavailable", "Authority is closing");
      }
      const url = new URL(request.url ?? "/", "http://localhost");
      const method = request.method ?? "GET";
      const ingress = providerRoutes.get(routeKey(method, url.pathname));
      if (
        ingress !== undefined &&
        (url.search === "" || ingress.route.accepts_query === true)
      ) {
        if (Buffer.byteLength(url.search, "utf8") > MAXIMUM_PROVIDER_QUERY_BYTES)
          throw new AuthorityOperationError("invalid_request", "request query is too large");
        const headers = singletonHeaders(request.headers);
        const disconnect = disconnectSignal(request, response);
        try {
          const result = await ingress.accept({
            route_id: ingress.route.route_id,
            method: ingress.route.method,
            path: ingress.route.path,
            raw_body: await rawBody(request, ingress.route.route_id === 'personal-meetings' ? CAPTURE_REQUEST_BYTES : PROVIDER_REQUEST_BODY_MAX_BYTES),
            content_type: headers["content-type"],
            headers,
            signal: disconnect.signal,
            ...(ingress.route.accepts_query === true
              ? { query: new URLSearchParams(url.search) }
              : {}),
          });
          disconnect.signal.throwIfAborted();
          providerResponse(response, result);
        } finally { disconnect.dispose(); }
        return;
      }
      if (
        method === "GET" &&
        url.pathname === ORGANIZATION_API_AUTHORITY_DESCRIPTOR_PATH &&
        url.search === ""
      ) {
        json(response, 200, { authority_descriptor: options.descriptor });
        return;
      }
      if (
        method === "POST" &&
        url.pathname === PERSON_SESSION_OIDC_BEGIN_PATH &&
        url.search === ""
      ) {
        for (const [state, handoff] of handoffs) {
          if (Date.parse(handoff.expires_at) <= Date.now()) handoffs.delete(state);
        }
        const input = validateOrganizationPersonOidcBeginRequest(
          await body(request),
        );
        if (
          !admitOidcBeginClient(
            oidcBeginWindows,
            oidcBeginClient(request),
            Date.now(),
          )
        ) {
          throw new AuthorityOperationError(
            "rate_limited",
            "person authentication failed",
          );
        }
        const begun = options.sessions.beginOidcLogin(
          input.kind === "identity_bootstrap"
            ? {
                kind: input.kind,
                login_grant: input.login_grant,
                ...(input.login_hint === undefined
                  ? {}
                  : { login_hint: input.login_hint }),
              }
            : { kind: input.kind },
        );
        if (input.loopback_handoff !== undefined) {
          handoffs.set(
            begun.state,
            Object.freeze({
              url: input.loopback_handoff.url,
              token: input.loopback_handoff.token,
              expires_at: begun.expires_at,
            }),
          );
        }
        json(response, 201, {
          authorization_url:
            await options.oidc_provider.buildAuthorizationUrl(begun),
          expires_at: begun.expires_at,
        });
        return;
      }
      if (
        method === "GET" &&
        url.pathname === PERSON_SESSION_OIDC_CALLBACK_PATH
      ) {
        const state = url.searchParams.get("state");
        const code = url.searchParams.get("code");
        const issuer = url.searchParams.get("iss");
        if (
          state === null ||
          code === null ||
          (issuer !== null && issuer !== options.expected_issuer)
        ) {
          throw new AuthorityOperationError(
            "unauthorized",
            "person authentication failed",
          );
        }
        const handoff = handoffs.get(state);
        // Delete before completion: a retry after a delivery or process fault
        // is an explicit fresh login, never a second credential delivery.
        handoffs.delete(state);
        let completed;
        try {
          completed = await options.sessions.completeOidcLogin({
            state,
            authorization_code: code,
          });
        } catch (error) {
          if (
            handoff !== undefined &&
            Date.parse(handoff.expires_at) > Date.now() &&
            error instanceof PersonOidcIdentityNotBoundError
          ) {
            handoffErrorHtml(response, {
              ...handoff,
              code: "identity_not_bound",
            });
            return;
          }
          if (
            handoff !== undefined &&
            Date.parse(handoff.expires_at) > Date.now() &&
            error instanceof PersonOidcRetryableError
          ) {
            handoffErrorHtml(response, { ...handoff, code: "retryable" });
            return;
          }
          throw error;
        }
        if (handoff === undefined || Date.parse(handoff.expires_at) <= Date.now()) {
          // A callback can still complete the Authority-side state after a
          // process restart, but credential bytes never fall back to JSON.
          void completed;
          expiredHandoffHtml(response);
        } else {
          handoffHtml(response, {
            url: handoff.url,
            token: handoff.token,
            session: completed,
          });
        }
        return;
      }
      if (
        method === "POST" &&
        url.pathname === PERSON_SESSION_REFRESH_PATH &&
        url.search === ""
      ) {
        json(
          response,
          200,
          options.sessions.refresh(
            validateOrganizationPersonSessionRefreshRequest(
              await body(request),
            ),
          ),
        );
        return;
      }
      if (
        method === "POST" &&
        url.pathname === PERSON_SESSION_REVOCATIONS_PATH &&
        url.search === ""
      ) {
        const value = await body(request);
        if (
          value === null ||
          typeof value !== "object" ||
          Array.isArray(value) ||
          Object.keys(value).length !== 0
        ) {
          throw new AuthorityOperationError(
            "invalid_request",
            "logout request must be empty",
          );
        }
        options.sessions.revoke({
          credential_kind: "access",
          credential: accessToken(request.headers.authorization),
          reason: "person_logout",
        });
        noContent(response);
        return;
      }
      try { if (await documents(request, response, url)) return; }
      catch (error) {
        if (error instanceof AuthorityOperationError) throw error;
        throw new AuthorityOperationError('unavailable', 'request failed');
      }
      try {
        const release = await projectRoute(request, url, options.project_context);
        if (release !== undefined) { release(response); return; }
      } catch (error) {
        if (error instanceof AuthorityOperationError) throw error;
        // Persistence/audit failures must keep the closed project error
        // contract while withholding the response and private diagnostics.
        throw new AuthorityOperationError('unavailable', 'request failed');
      }
      if (
        url.pathname === PERSON_EMPLOYEES_PATH_V1 &&
        url.search === ""
      ) {
        const authenticated = accessToken(request.headers.authorization);
        if (method === "GET") {
          json(
            response,
            200,
            options.person_employees.list({ access_token: authenticated }),
          );
          return;
        }
        const requestBody = await body(request);
        if (method === "POST") {
          json(
            response,
            201,
            options.person_employees.invite({
              access_token: authenticated,
              body: requestBody,
            }),
          );
          return;
        }
        if (method === "PUT") {
          json(
            response,
            201,
            options.person_employees.reissue({
              access_token: authenticated,
              body: requestBody,
            }),
          );
          return;
        }
        if (method === "DELETE") {
          options.person_employees.revoke({
            access_token: authenticated,
            body: requestBody,
          });
          noContent(response);
          return;
        }
      }
      if (method === "GET" && url.pathname === PERSON_RECORDS_PATH_V1) {
        const exactRecord = recordSha256(url);
        const limit = exactRecord === undefined ? recordLimit(url) : undefined;
        json(
          response,
          200,
          options.person_record_read.list({
            access_token: accessToken(request.headers.authorization),
            ...(limit === undefined ? {} : { limit }),
            ...(exactRecord === undefined
              ? {}
              : { record_sha256: exactRecord }),
          }),
        );
        return;
      }
      if (
        method === "POST" &&
        url.pathname === PERSON_RECORDS_PATH_V1 &&
        url.search === ""
      ) {
        const input = recordSearchInput(await body(request));
        json(
          response,
          200,
          options.person_record_search.search({
            access_token: accessToken(request.headers.authorization),
            ...input,
          }),
        );
        return;
      }
      const personGet = method === "GET" ? personReadGets.get(url.pathname) : undefined;
      if (personGet !== undefined) {
        // Authenticated first; only the project activity read accepts the own-notes opt-in.
        const access_token = accessToken(request.headers.authorization);
        options.sessions.authenticateAccess({ access_token });
        const includeOwnNotes = url.pathname === PERSON_PROJECT_ACTIVITY_PATH_V1 && url.search === PERSON_PROJECT_ACTIVITY_OWN_NOTES_QUERY;
        if ((url.search !== "" && !includeOwnNotes) || (await rawBody(request)).byteLength !== 0) {
          throw new AuthorityOperationError("invalid_request", "request is invalid");
        }
        const disconnect = disconnectSignal(request, response);
        try {
          json(response, 200, await (includeOwnNotes ? options.person_project_activity.read({ access_token, signal: disconnect.signal, include_own_notes: true })
            : personGet.read({ access_token, signal: disconnect.signal })));
        } finally {
          disconnect.dispose();
        }
        return;
      }
      if (method === "POST" && url.search === "") {
        const personRead = personReadPosts.get(url.pathname);
        if (personRead !== undefined) { await personRead(request, response); return; }
      }
      fail(response, 404, "not_found");
    } catch (error) {
      const { status, code, message } = failureOf(error);
      fail(response, status, code, message);
    } finally {
      if (responseFinished !== undefined) await responseFinished;
      activeHttp -= 1;
      annotateCoreRuntimeV1({ counts: { http_status: streamedFailureStatus.get(response) ?? response.statusCode, active_http: activeHttp } });
    }
  }, options.core_runtime_observation));
  server.requestTimeout = PERSON_DOCUMENT_TRANSFER_DEADLINE_MS;
  return server;
}
