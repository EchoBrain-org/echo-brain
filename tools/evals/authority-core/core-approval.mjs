import { randomUUID } from "node:crypto";
import { bindApprovalWorkflowStateV1 } from "../../../packages/organization-processing/dist/admitted-meeting-processing/approval-workflow-state-v1.js";
import { SqliteProjectContextRepositoryV1 } from "../../../services/organization-authority/dist/adapters/persistence/sqlite/project-context-v1.js";
import { createProjectContextApplicationV1 } from "../../../services/organization-authority/dist/application/project-context-application-v1.js";
import { approvalReviewV1, createApprovalCoreV1 } from "../../../services/organization-authority/dist/composition/approval-core-v1.js";
import { AuthorityOperationError } from "../../../packages/organization-authority-kernel/dist/domain/errors.js";
import { personToolAuthenticationV1 } from "../../../services/organization-authority/dist/composition/person-tool-authentication-v1.js";

export const CORE_APPROVAL_POLICIES = Object.freeze({
  restricted: "restricted-reviewer-person-v2",
  project: "project-members-readable-person-v1",
});

function identifier(value, label) {
  // Same form as the approval core's command id.
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) {
    throw new TypeError(`${label} must be a canonical identifier`);
  }
  return value;
}

function nonEmptyText(value, label) {
  if (typeof value !== "string" || value.length === 0) throw new TypeError(`${label} is required`);
  return value;
}

function person(value, role) {
  if (value === undefined) {
    if (role === "employee") return undefined;
    throw new TypeError("owner is required");
  }
  return Object.freeze({
    access_token: nonEmptyText(value.access_token, `${role}.access_token`),
    principal_id: identifier(value.principal_id, `${role}.principal_id`),
    membership_id: identifier(value.membership_id, `${role}.membership_id`),
  });
}

function createAudienceProject({ database, sessions, owner, employee }) {
  const projects = createProjectContextApplicationV1({
    authenticate: (access_token) => sessions.authenticateAccess({ access_token }),
    repository: new SqliteProjectContextRepositoryV1(database),
  });
  const { project_id } = projects.createProject(owner.access_token, {
    schema_version: 1, kind: "echo-project-create-v1", request_id: randomUUID(), name: "Core audience",
  });
  if (employee !== undefined) {
    projects.addMember(owner.access_token, {
      schema_version: 1, kind: "echo-project-member-add-v1", request_id: randomUUID(), project_id, membership_id: employee.membership_id,
    });
  }
  return project_id;
}

export async function createCoreApproval({ context, input, owner, employee, sessions } = {}) {
  if (context === null || typeof context !== "object") throw new TypeError("context is required");
  if (typeof input?.source_key !== "string" || typeof input.intake?.currentPerson !== "function") {
    throw new TypeError("input must be the admitted core personal source");
  }
  if (typeof sessions?.authenticateAccess !== "function") throw new TypeError("real Person sessions are required");
  for (const field of ["authority_database", "state", "record_append", "signer", "next_envelope_id"]) {
    if (context[field] === undefined) throw new TypeError(`context.${field} is required`);
  }
  const ownerActor = person(owner, "owner");
  const employeeActor = person(employee, "employee");
  const database = context.authority_database;
  const authenticate = personToolAuthenticationV1(sessions);
  const audience_project_id = createAudienceProject({ database, sessions, owner: ownerActor, employee: employeeActor });
  const projectOf = (policy_id) => {
    if (policy_id === CORE_APPROVAL_POLICIES.restricted) return null;
    if (policy_id === CORE_APPROVAL_POLICIES.project) return audience_project_id;
    throw new TypeError("policy_id is unsupported");
  };

  const core = await createApprovalCoreV1(database, {
    state: bindApprovalWorkflowStateV1(context.state, () => {
      if (database.inTransaction) throw new Error("Approval state transaction must be idle");
    }),
    record_append: context.record_append,
    signer: context.signer,
    coordinates: context.coordinates,
    next_envelope_id: context.next_envelope_id,
    ...(context.on_terminal_action_queued === undefined ? {} : { on_terminal_action_queued: context.on_terminal_action_queued }),
  }, {
    suggestions: () => [],
    projects: (actor, ids) => { for (const id of ids) input.intake.currentPerson(actor, id); },
  });

  return Object.freeze({
    stager: core.stager,
    processing: core.processing,
    audience_project_id,
    readPresentation(approval_id) {
      const view = core.proposal(identifier(approval_id, "approval_id"));
      if (view?.status !== "pending") return undefined;
      return approvalReviewV1(view.snapshot_json);
    },
    /** `offer_id` is the core's idempotency key. */
    async offerApproval({ approval_id, actor: role = "owner", policy_id, offer_id } = {}) {
      identifier(approval_id, "approval_id");
      const command_id = identifier(offer_id, "offer_id");
      const project_id = projectOf(policy_id);
      const reviewer = role === "owner" ? ownerActor : role === "employee" ? employeeActor : undefined;
      if (reviewer === undefined) throw new TypeError("actor must name a configured owner or employee");
      const view = core.proposal(approval_id);
      const snapshot_sha256 = view?.snapshot_sha256;
      if (snapshot_sha256 === undefined) throw new Error("approval must be durably staged before an action is offered");
      const routes = approvalReviewV1(view.snapshot_json).items.map((item) => ({ signal_id: item.signal_id, project_ids: project_id === null ? [] : [project_id] }));
      // The core itself checks the proposal's reviewer and each chosen project.
      const authorize = () => {
        const authorization = authenticate(reviewer.access_token);
        if (authorization.principal_id !== reviewer.principal_id || authorization.membership_id !== reviewer.membership_id) {
          throw new Error("authenticated Person actor does not match the offered action");
        }
        return {
          actor: { organization_id: authorization.organization_id, principal_id: authorization.principal_id, membership_id: authorization.membership_id },
          evidence: { kind: "person-session", sha256: authorization.authorization_sha256 },
        };
      };
      const result = core.decide("desktop", {
        approval_id, command_id, snapshot_sha256, action: "approve", routes, owners: [],
      }, authorize);
      if (result.kind === "already_decided") throw new AuthorityOperationError("stale_access_state", "Meeting review has already been resolved");
      if (result.kind === "stale") throw new AuthorityOperationError("stale_access_state", "Meeting review has changed");
      return Object.freeze({ status: result.status, idempotent: result.kind === "replayed" });
    },
  });
}
